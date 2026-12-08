import { expo } from "@better-auth/expo"
import { redisStorage } from "@better-auth/redis-storage"
import { ensureCustomer, grantSignupPromo, syncSeats } from "@repo/billing"
import { getBetaAvailability, hostedBetaConfig } from "@repo/billing/beta"
import { and, db, eq, LOR_USER_ID, ne, schema } from "@repo/db"
import { AGENT_CREATED_CHANNEL } from "@repo/db/constants"
import { assertWorkspaceActive } from "@repo/db/queries/beta-access"
import { joinVisibleChats } from "@repo/db/queries/chat-members"
import { env } from "@repo/env/server"
import { captureServerEvent } from "@repo/logger"
import { pickWorkspaceAvatarColor } from "@repo/utils/avatar-colors"
import { features } from "@repo/utils/features"
import { escapeHtml } from "@repo/utils/html"
import {
  APIError,
  createAuthMiddleware,
  getSessionFromCtx,
} from "better-auth/api"
import { betterAuth } from "better-auth/minimal"
import { admin, organization, twoFactor } from "better-auth/plugins"
import Redis from "ioredis"
import { Resend } from "resend"
import { betaAdapter } from "./beta-adapter"
import { invitationUrl, verifyInvitationSignature } from "./invitations"
import { logger } from "./logger"
import {
  ac,
  admin as adminRole,
  canAssignWorkspaceRole,
  isWorkspaceRole,
  member as memberRole,
  owner as ownerRole,
  parseRolePermission,
} from "./permissions"
import { notifySignup, signupUser } from "./signup-notifications"
import { seedWorkspaceTemplate } from "./workspace-template"

const redis = new Redis(env.REDIS_URL)
export const SESSION_REVOKED_CHANNEL = "lor:session-revoked"
export const USER_ACCESS_REVOKED_CHANNEL = "lor:user-access-revoked"
const sessionStorage = redisStorage({ client: redis, keyPrefix: "lor:" })

async function publishRevocation(channel: string, id: string) {
  await redis.publish(channel, id).catch((err) => {
    logger.warn({ err }, "Auth revocation notification failed")
  })
}

const secondaryStorage = {
  ...sessionStorage,
  async delete(key: string) {
    const cached = await sessionStorage.get(key)
    await sessionStorage.delete(key)
    if (!cached) return
    try {
      const value: unknown = JSON.parse(cached)
      if (
        value &&
        typeof value === "object" &&
        "session" in value &&
        value.session &&
        typeof value.session === "object" &&
        "id" in value.session &&
        typeof value.session.id === "string"
      ) {
        await publishRevocation(SESSION_REVOKED_CHANNEL, value.session.id)
      }
    } catch {
      // Other secondary-storage entries are not session records.
    }
  },
}
const resend = new Resend(env.RESEND_API_KEY)
// Email clients need an sRGB fallback for Lor's primary token:
// oklch(0.48 0.19 293) from packages/ui/src/styles/lor-tokens.css.
const EMAIL_PRIMARY_COLOR = "#663cbc"

async function nextWorkspaceAvatarColor(workspaceId: string, userId: string) {
  const memberships = await db
    .select({ avatarColor: schema.workspaceMember.avatarColor })
    .from(schema.workspaceMember)
    .where(
      and(
        eq(schema.workspaceMember.workspaceId, workspaceId),
        ne(schema.workspaceMember.userId, userId)
      )
    )

  return pickWorkspaceAvatarColor(
    memberships.map((membership) => membership.avatarColor),
    `${workspaceId}:${userId}`
  )
}

// Lor is a member of every workspace so it's mentionable and receives fanout.
async function addLorToWorkspace(workspaceId: string) {
  const avatarColor = await nextWorkspaceAvatarColor(workspaceId, LOR_USER_ID)
  await db.insert(schema.workspaceMember).values({
    workspaceId,
    userId: LOR_USER_ID,
    role: "member",
    avatarColor,
  })
}

// A minimal cold-start scaffold for Lor's brain so it has obvious places to
// file knowledge. Folders only; pages/structure still emerge from write-back.
const DEFAULT_BRAIN_FOLDERS = ["people", "projects", "decisions"]

async function seedBrainTaxonomy(workspaceId: string) {
  await db
    .insert(schema.brainNode)
    .values(
      DEFAULT_BRAIN_FOLDERS.map((name) => ({
        workspaceId,
        kind: "folder" as const,
        parentId: null,
        name,
      }))
    )
    .onConflictDoNothing()
}

// Parsed workspace_role grants for a custom role; null for static roles or a
// missing/malformed custom role.
async function customRoleGrants(workspaceId: string, role: string) {
  if (isWorkspaceRole(role)) return null
  const row = await db
    .select({ permission: schema.workspaceRole.permission })
    .from(schema.workspaceRole)
    .where(
      and(
        eq(schema.workspaceRole.workspaceId, workspaceId),
        eq(schema.workspaceRole.role, role)
      )
    )
    .limit(1)
    .then((rows) => rows[0])
  return row ? parseRolePermission(row.permission) : null
}

// A fresh self-hosted install has no people yet (only the seeded bot users),
// so its first account may sign up without an invitation.
export async function isFirstAccount() {
  const human = await db
    .select({ id: schema.user.id })
    .from(schema.user)
    .where(eq(schema.user.isBot, false))
    .limit(1)
  return human.length === 0
}

// A sign-up's invitation id when its signature checks out; an unsigned or
// forged one is no invitation.
function signedInvitationId(body: unknown): string | null {
  const { invitationId, invitationSig } =
    (body as { invitationId?: unknown; invitationSig?: unknown } | null) ?? {}
  return typeof invitationId === "string" &&
    typeof invitationSig === "string" &&
    verifyInvitationSignature(invitationId, invitationSig)
    ? invitationId
    : null
}

export const auth = betterAuth({
  baseURL: env.NEXT_PUBLIC_API_URL,
  database: betaAdapter,
  secret: env.BETTER_AUTH_SECRET,
  secondaryStorage,
  // Clients use /v1 for moderation, role deletion and workspace settings,
  // which enforce Lor's ownership, hierarchy, reassignment, logo and
  // socket-revocation rules.
  disabledPaths: [
    "/organization/update",
    "/organization/update-member-role",
    "/organization/remove-member",
    "/organization/delete-role",
    "/organization/leave",
  ],
  rateLimit: {
    enabled: true,
    window: 60,
    max: 100,
    storage: "secondary-storage",
    customRules: {
      "/sign-in/*": { window: 10, max: 5 },
      "/sign-up/*": { window: 60, max: 5 },
      "/request-password-reset": { window: 60, max: 3 },
      "/send-verification-email": { window: 60, max: 3 },
      "/reset-password/*": { window: 60, max: 5 },
      "/two-factor/*": { window: 10, max: 3 },
      // Each invite sends an email to any address; keep Lor from being a
      // spam relay.
      "/organization/invite-member": { window: 60 * 60, max: 60 },
    },
  },
  user: {
    additionalFields: {
      // Unused since /onboarding replaced the modal; column drop is a later
      // cleanup (reference/onboarding.md, Step 10).
      onboardingCompleted: {
        type: "boolean",
        defaultValue: false,
        input: false,
        returned: true,
      },
      bio: {
        type: "string",
        returned: true,
        required: false,
      },
      status: {
        type: "string",
        returned: true,
        required: false,
      },
    },
  },
  trustedOrigins: [
    ...(env.NODE_ENV === "development"
      ? [
          "http://localhost:3000",
          "http://localhost:3001",
          "http://127.0.0.1:3000",
          "http://127.0.0.1:3001",
          "exp://",
        ]
      : []),
    ...(env.NODE_ENV !== "production" ? ["lor-dev://"] : []),
    "tauri://localhost",
    "lor://",
    ...env.TRUSTED_ORIGINS.split(",").filter(Boolean),
  ],
  emailAndPassword: {
    enabled: true,
    requireEmailVerification: true,
    revokeSessionsOnPasswordReset: true,
    async sendResetPassword({ user, url }) {
      if (env.NODE_ENV === "development") {
        logger.info({ email: user.email, url }, "Password reset link (dev)")
      }
      resend.emails
        .send({
          from: env.EMAIL_FROM,
          to: user.email,
          subject: "Reset your Lor password",
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 0;">
              <h2 style="margin: 0 0 8px; font-size: 24px; color: #1a1a1a;">Reset Your Password</h2>
              <p style="margin: 0 0 24px; color: #555; font-size: 16px; line-height: 1.5;">Click the button below to reset your password.</p>
              <a href="${url}" style="display: inline-block; background: ${EMAIL_PRIMARY_COLOR}; color: #fff; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Reset Password</a>
              <p style="color: #999; font-size: 13px; margin-top: 24px; line-height: 1.4;">If you didn't request a password reset, you can safely ignore this email.</p>
            </div>
          `,
        })
        .then(({ data, error }) => {
          if (error) {
            logger.error({ err: error }, "Failed to send reset password email")
          } else {
            logger.info({ emailId: data?.id }, "Reset password email sent")
          }
        })
    },
  },
  emailVerification: {
    sendOnSignIn: true,
    sendOnSignUp: true,
    autoSignInAfterVerification: true,
    async sendVerificationEmail({ user, url, token }) {
      // Invite sign-ups start verified (databaseHooks below).
      if (user.emailVerified) return
      // Local installs often run without a verified Resend domain.
      if (env.NODE_ENV === "development") {
        logger.info({ email: user.email, url }, "Verification link (dev)")
      }
      resend.emails
        .send({
          from: env.EMAIL_FROM,
          to: user.email,
          subject: "Verify your Lor email",
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 0;">
              <h2 style="margin: 0 0 8px; font-size: 24px; color: #1a1a1a;">Welcome to Lor</h2>
              <p style="margin: 0 0 24px; color: #555; font-size: 16px; line-height: 1.5;">Click the button below to verify your email address and get started.</p>
              <a href="${url}" style="display: inline-block; background: ${EMAIL_PRIMARY_COLOR}; color: #fff; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Verify Email</a>
              <p style="color: #999; font-size: 13px; margin-top: 24px; line-height: 1.4;">If you didn't create a Lor account, you can safely ignore this email.</p>
            </div>
          `,
        })
        .then(({ error }) => {
          if (error) {
            logger.error({ err: error }, "Failed to send verification email")
          }
        })
    },
  },
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (
        !hostedBetaConfig().enabled ||
        !ctx.path?.startsWith("/organization/") ||
        ctx.request?.method !== "POST"
      )
        return
      const operation = ctx.path.slice("/organization/".length)
      if (
        [
          "create",
          "set-active",
          "leave",
          "delete",
          "remove-member",
          "reject-invitation",
          "cancel-invitation",
          "has-permission",
        ].includes(operation)
      )
        return
      const session = await getSessionFromCtx(ctx)
      if (!session) return
      let organizationId: unknown =
        ctx.body?.organizationId ??
        (session.session as { activeOrganizationId?: string })
          .activeOrganizationId
      if (ctx.body?.invitationId) {
        const [invite] = await db
          .select({ workspaceId: schema.invitation.workspaceId })
          .from(schema.invitation)
          .where(eq(schema.invitation.id, ctx.body.invitationId))
        organizationId = invite?.workspaceId
      }
      if (typeof organizationId !== "string")
        throw new APIError("FORBIDDEN", {
          message: "Choose an active beta workspace",
        })
      try {
        await assertWorkspaceActive(organizationId)
      } catch {
        throw new APIError("FORBIDDEN", {
          message:
            "This workspace's beta is not active. Saved work remains readable.",
        })
      }
    }),
    after: createAuthMiddleware(async (ctx) => {
      if (ctx.context.returned instanceof APIError) return
      if (ctx.path === "/sign-in/email") {
        // A 2FA challenge returns no user, so it doesn't count as a sign-in.
        const user = signupUser(ctx.context.returned)
        if (user) {
          captureServerEvent({ distinctId: user.id, event: "user_signed_in" })
        }
        return
      }
      if (ctx.path === "/organization/accept-invitation") {
        const accepted = ctx.context.returned as {
          member?: { userId: string; organizationId: string }
        } | null
        if (accepted?.member) {
          captureServerEvent({
            distinctId: accepted.member.userId,
            event: "workspace_joined",
            properties: {
              workspace_id: accepted.member.organizationId,
              source: "email_invite",
            },
          })
        }
        return
      }
      if (ctx.path !== "/sign-up/email") return
      // The endpoint has finished; notification failures cannot fail signup.
      void notifySignup(ctx.context.returned)
    }),
  },
  databaseHooks: {
    user: {
      create: {
        // Signing up from a signed invite link proves the inbox, so the
        // account starts verified.
        before: async (user, ctx) => {
          if (ctx?.path !== "/sign-up/email") return
          const refuseSelfSignup = async () => {
            const beta = await getBetaAvailability()
            if (
              (beta.enabled ? !beta.open : !features.selfSignups) &&
              !(await isFirstAccount())
            ) {
              throw new APIError("FORBIDDEN", {
                message:
                  "Self signups are temporarily closed. Ask your workspace admin for an email invitation.",
              })
            }
          }
          const invitationId = signedInvitationId(ctx.body)
          if (!invitationId) {
            await refuseSelfSignup()
            return
          }
          const invitation = await db
            .select({
              email: schema.invitation.email,
              status: schema.invitation.status,
              expiresAt: schema.invitation.expiresAt,
            })
            .from(schema.invitation)
            .where(eq(schema.invitation.id, invitationId))
            .limit(1)
            .then((rows) => rows[0])
          if (
            invitation?.status !== "pending" ||
            invitation.expiresAt <= new Date() ||
            invitation.email !== user.email
          ) {
            await refuseSelfSignup()
            return
          }
          return { data: { ...user, emailVerified: true } }
        },
        after: async (user, ctx) => {
          if (ctx?.path !== "/sign-up/email") return
          captureServerEvent({
            distinctId: user.id,
            event: "user_signed_up",
            properties: {
              from_invitation: signedInvitationId(ctx.body) !== null,
            },
          })
        },
      },
    },
  },
  advanced: {
    // Cloudflare → Railway. Never X-Forwarded-For (client-controlled). The
    // origin must only accept traffic through Cloudflare, or
    // cf-connecting-ip is spoofable.
    ipAddress: {
      ipAddressHeaders: ["cf-connecting-ip", "x-real-ip"],
    },
    cookiePrefix: "lor",
    database: {
      generateId: false,
    },
    useSecureCookies: env.NODE_ENV === "production",
    crossSubDomainCookies: {
      enabled: !!env.COOKIE_DOMAIN,
      domain: env.COOKIE_DOMAIN || undefined,
    },
  },
  session: {
    cookieCache: {
      enabled: false,
    },
  },
  plugins: [
    organization({
      ac,
      // Workspaces are created only through POST /v1/workspaces, which mints
      // the URL key server-side (a system call, so this doesn't block it).
      allowUserToCreateOrganization: false,
      // better-auth rejects invite accepts past 100 members by default; link
      // and domain joins have no cap.
      membershipLimit: Number.MAX_SAFE_INTEGER,
      invitationExpiresIn: 7 * 24 * 60 * 60,
      requireEmailVerificationOnInvitation: true,
      async sendInvitationEmail({ id, email, organization, inviter }) {
        const workspaceName = escapeHtml(organization.name)
        const { error } = await resend.emails.send({
          from: env.EMAIL_FROM,
          to: email,
          subject: `${inviter.user.name} invited you to ${organization.name} on Lor`,
          html: `
            <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 32px 0;">
              <h2 style="margin: 0 0 8px; font-size: 24px; color: #1a1a1a;">Join ${workspaceName} on Lor</h2>
              <p style="margin: 0 0 24px; color: #555; font-size: 16px; line-height: 1.5;">${escapeHtml(inviter.user.name)} (${escapeHtml(inviter.user.email)}) invited you to the ${workspaceName} workspace on Lor.</p>
              <a href="${invitationUrl(id)}" style="display: inline-block; background: ${EMAIL_PRIMARY_COLOR}; color: #fff; padding: 12px 28px; border-radius: 8px; text-decoration: none; font-weight: 600; font-size: 16px;">Accept invite</a>
              <p style="color: #999; font-size: 13px; margin-top: 24px; line-height: 1.4;">This invite expires in 7 days. If you weren't expecting it, you can safely ignore this email.</p>
            </div>
          `,
        })
        if (error) {
          logger.error(
            { err: error, invitationId: id },
            "Failed to send invitation email"
          )
          // The invitation row exists; the inviter can resend it.
          throw new APIError("BAD_GATEWAY", {
            message: "Couldn't send the invite email",
          })
        }
      },
      roles: {
        owner: ownerRole,
        admin: adminRole,
        member: memberRole,
      },
      schema: {
        organization: {
          modelName: "workspace",
          additionalFields: {
            ownerId: {
              type: "string",
              fieldName: "ownerId",
              references: {
                field: "id",
                model: "user",
                onDelete: "restrict",
              },
              required: false,
              input: false,
              returned: true,
            },
            // Written only through /v1/workspaces routes (normalized there),
            // returned so organization.list() carries them to clients.
            description: {
              type: "string",
              required: false,
              input: false,
              returned: true,
            },
            website: {
              type: "string",
              required: false,
              input: false,
              returned: true,
            },
            joinDomain: {
              type: "string",
              required: false,
              input: false,
              returned: true,
            },
            setupCompletedAt: {
              type: "date",
              required: false,
              input: false,
              returned: true,
            },
          },
        },
        member: {
          modelName: "workspaceMember",
          fields: {
            organizationId: "workspaceId",
          },
          additionalFields: {
            avatarColor: {
              type: "string",
              fieldName: "avatarColor",
              required: true,
              input: false,
              returned: true,
            },
          },
        },
        invitation: {
          fields: {
            organizationId: "workspaceId",
          },
        },
        session: {
          fields: {
            activeOrganizationId: "activeWorkspaceId",
          },
        },
        organizationRole: {
          modelName: "workspaceRole",
          fields: {
            organizationId: "workspaceId",
          },
        },
      },
      organizationHooks: {
        beforeDeleteOrganization: async ({ organization, user }) => {
          const current = await db
            .select({ ownerId: schema.workspace.ownerId })
            .from(schema.workspace)
            .where(eq(schema.workspace.id, organization.id))
            .limit(1)
            .then((rows) => rows[0])
          if (current?.ownerId !== user.id) {
            throw new APIError("FORBIDDEN", {
              message: "Only the workspace owner can delete it",
            })
          }
        },
        afterRemoveMember: async ({ member }) => {
          await publishRevocation(USER_ACCESS_REVOKED_CHANNEL, member.userId)
          void syncSeats(member.organizationId)
        },
        beforeCreateOrganization: async ({ organization, user }) => {
          if (hostedBetaConfig().enabled && !user.emailVerified)
            throw new APIError("FORBIDDEN", {
              message: "Verify your email before creating a beta team",
            })
          return { data: { ...organization, ownerId: user.id } }
        },
        beforeUpdateOrganization: async ({ organization, member }) => {
          if (organization.slug === undefined) return
          const current = await db
            .select({ slug: schema.workspace.slug })
            .from(schema.workspace)
            .where(eq(schema.workspace.id, member.organizationId))
            .limit(1)
            .then((rows) => rows[0])
          if (organization.slug !== current?.slug) {
            throw new APIError("BAD_REQUEST", {
              message: "Workspace keys cannot be changed",
            })
          }
        },
        // A new member starts in every chat they can see
        // (reference/agents-and-chats.md, decision 35).
        afterAddMember: async ({ member }) => {
          await joinVisibleChats({
            workspaceId: member.organizationId,
            userIds: [member.userId],
          }).catch((error) =>
            logger.error(
              { err: error, workspaceId: member.organizationId },
              "Failed to put a new member in the workspace's chats"
            )
          )
        },
        beforeAddMember: async ({ member }) => {
          const avatarColor = await nextWorkspaceAvatarColor(
            member.organizationId,
            member.userId
          )
          return { data: { ...member, avatarColor } }
        },
        // Ownership lives in workspace.ownerId, so "owner" is never an
        // invitable role, and a member holds exactly one role. Inviters
        // follow the same role-assignment rule as role changes.
        beforeCreateInvitation: async ({ invitation }) => {
          const roles = invitation.role.split(",")
          const [role] = roles
          if (roles.length !== 1 || !role || role === "owner") {
            throw new APIError("BAD_REQUEST", {
              message: "Invite with one role other than owner",
            })
          }
          const inviter = await db
            .select({
              role: schema.workspaceMember.role,
              ownerId: schema.workspace.ownerId,
            })
            .from(schema.workspaceMember)
            .innerJoin(
              schema.workspace,
              eq(schema.workspace.id, schema.workspaceMember.workspaceId)
            )
            .where(
              and(
                eq(
                  schema.workspaceMember.workspaceId,
                  invitation.organizationId
                ),
                eq(schema.workspaceMember.userId, invitation.inviterId)
              )
            )
            .limit(1)
            .then((rows) => rows[0])
          const authority = inviter && {
            role: inviter.role,
            isOwner: inviter.ownerId === invitation.inviterId,
            customGrants: await customRoleGrants(
              invitation.organizationId,
              inviter.role
            ),
          }
          if (
            !authority ||
            !canAssignWorkspaceRole(
              authority,
              role,
              await customRoleGrants(invitation.organizationId, role)
            )
          ) {
            throw new APIError("FORBIDDEN", {
              message: "You cannot invite someone with that role",
            })
          }
        },
        // Accept inserts the member with no duplicate check, so someone who
        // joined by link or domain first would hit the unique index.
        beforeAcceptInvitation: async ({ invitation, user }) => {
          const existing = await db
            .select({ id: schema.workspaceMember.id })
            .from(schema.workspaceMember)
            .where(
              and(
                eq(
                  schema.workspaceMember.workspaceId,
                  invitation.organizationId
                ),
                eq(schema.workspaceMember.userId, user.id)
              )
            )
            .limit(1)
          if (existing.length > 0) {
            throw new APIError("BAD_REQUEST", {
              message: "You're already a member of this workspace",
            })
          }
        },
        // Accept inserts the member directly, so beforeAddMember never runs.
        afterAcceptInvitation: async ({ member }) => {
          try {
            const avatarColor = await nextWorkspaceAvatarColor(
              member.organizationId,
              member.userId
            )
            await db
              .update(schema.workspaceMember)
              .set({ avatarColor })
              .where(eq(schema.workspaceMember.id, member.id))
          } catch (error) {
            logger.error(
              { err: error, workspaceId: member.organizationId },
              "Failed to set avatar color for invited member"
            )
          }
          await joinVisibleChats({
            workspaceId: member.organizationId,
            userIds: [member.userId],
          }).catch((error) =>
            logger.error(
              { err: error, workspaceId: member.organizationId },
              "Failed to put an invited member in the workspace's chats"
            )
          )
          void syncSeats(member.organizationId)
        },
        afterCreateOrganization: async ({ organization }) => {
          try {
            const agentId = await seedWorkspaceTemplate(organization.id)
            // The worker makes the new agent's computer ahead of its first
            // use (reference/agent-computer.md).
            await redis
              .publish(AGENT_CREATED_CHANNEL, agentId)
              .catch((err) =>
                logger.warn({ err }, "Agent created notification failed")
              )
          } catch (error) {
            logger.error(
              { err: error, workspaceId: organization.id },
              "Failed to seed default channels for workspace"
            )
          }

          try {
            await addLorToWorkspace(organization.id)
          } catch (error) {
            logger.error(
              { err: error, workspaceId: organization.id },
              "Failed to add Lor to workspace"
            )
          }

          try {
            await seedBrainTaxonomy(organization.id)
          } catch (error) {
            logger.error(
              { err: error, workspaceId: organization.id },
              "Failed to seed brain taxonomy for workspace"
            )
          }

          // No-ops when billing is disabled; every later Autumn call also
          // falls back to get-or-create, so a failure here self-heals.
          await ensureCustomer(organization.id, organization.name)
          if (!hostedBetaConfig().enabled)
            await grantSignupPromo(organization.id)
        },
      },
      dynamicAccessControl: {
        enabled: true,
        maximumRolesPerOrganization: 32,
      },
    }),
    admin(),
    twoFactor(),
    expo(),
  ],
})

export type Session = typeof auth.$Infer.Session
export type ActiveWorkspace = typeof auth.$Infer.ActiveOrganization
export type ActiveWorkspaceMember = ActiveWorkspace["members"][number]
