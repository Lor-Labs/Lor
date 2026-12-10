import { LOR_USER_ID } from "@repo/db/constants"
import { faceRef } from "@repo/utils/faces"
import type { ReactNode } from "react"
import { AgentCreature } from "@/components/agent/agent-creature"
import { ComputerAskCard } from "@/components/chat/agent-ask"
import {
  GithubAskCard,
  GithubAskWaiting,
} from "@/components/chat/github-access-card"
import { BubbleRow } from "@/components/chat/message-bubble"
import { MessageItem } from "@/components/chat/message-item"
import { SessionCardView } from "@/components/chat/session-card"
import { SessionPreviewCardView } from "@/components/chat/session-preview-card"
import type { Message } from "@/lib/api-types"

// Dev-only: the cards an agent hangs under a bubble in a chat, each in
// every state, with made-up data. In a chat they need a worker's turn (a
// started session, a shared preview, an ask), so this is where they are
// looked at: session-card, session-preview-card, agent-ask's computer card
// and github-access-card.

const RUNE = faceRef("lor", "#8e5bff")
const OPEN = {
  to: "/$workspaceSlug/session/$sessionId" as const,
  params: { workspaceSlug: "lab", sessionId: "lab" },
}
// A page to stand in for a session's preview picture.
const PAGE = `data:image/svg+xml,${encodeURIComponent(
  `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400" viewBox="0 0 640 400" font-family="system-ui,sans-serif"><rect width="640" height="400" fill="#fff"/><rect x="24" y="20" width="14" height="14" rx="3" fill="#111"/><text x="48" y="32" font-size="13" font-weight="600" fill="#111">Acme</text><text x="100" y="32" font-size="12" fill="#888">Payments</text><text x="168" y="32" font-size="12" fill="#111">Retries</text><text x="226" y="32" font-size="12" fill="#888">Customers</text><rect y="52" width="640" height="1" fill="#eee"/><text x="24" y="100" font-size="22" font-weight="700" fill="#111">Failed payments</text><rect x="524" y="78" width="92" height="32" rx="6" fill="#2563eb"/><text x="570" y="99" font-size="13" font-weight="600" fill="#fff" text-anchor="middle">Retry all</text><rect x="24" y="130" width="592" height="186" rx="8" fill="none" stroke="#e5e5e5"/><text x="44" y="166" font-size="13" fill="#111">Northwind Ltd</text><text x="430" y="166" font-size="13" fill="#555" text-anchor="end">$1,240</text><rect x="446" y="148" width="150" height="26" rx="13" fill="#e8f0fe"/><text x="521" y="166" font-size="12" font-weight="600" fill="#2563eb" text-anchor="middle">Card updated</text><rect x="24" y="192" width="592" height="1" fill="#eee"/><text x="44" y="228" font-size="13" fill="#111">Harbor Co</text><text x="430" y="228" font-size="13" fill="#555" text-anchor="end">$380</text><rect x="496" y="210" width="100" height="26" rx="13" fill="#f1f1f1"/><text x="546" y="228" font-size="12" font-weight="600" fill="#333" text-anchor="middle">Retrying</text><rect x="24" y="254" width="592" height="1" fill="#eee"/><text x="44" y="290" font-size="13" fill="#111">Pine and Fog</text><text x="430" y="290" font-size="13" fill="#555" text-anchor="end">$96</text><rect x="496" y="272" width="100" height="26" rx="13" fill="#f1f1f1"/><text x="546" y="290" font-size="12" font-weight="600" fill="#333" text-anchor="middle">Retrying</text></svg>`
)}`
const PICTURE = {
  url: PAGE,
  width: 640,
  height: 400,
  capturedAt: "2026-12-09T14:14:00Z",
  page: "localhost:3000/retries",
}
const noop = () => {}

// An agent's "started a code session" line as the API sends it: in a
// chat's bubbles the message row draws it as the session's card.
const STARTED_LINE = {
  id: "lab-started",
  channelId: "lab",
  authorId: LOR_USER_ID,
  agentId: null,
  author: { id: LOR_USER_ID, name: "Lor", image: null, avatarColor: null },
  content: "Started a code session: Retry after a card update",
  type: "event",
  eventType: "agent_session_started",
  eventPayload: {
    sessionId: "lab-session",
    title: "Retry after a card update",
    repoFullName: "acme/billing",
  },
  createdAt: "2026-12-09T14:14:00Z",
  editedAt: null,
  pinned: false,
  mentions: [],
  reactions: [],
  attachments: [],
  embeds: [],
  referencedMessage: null,
  threadRootId: null,
} as unknown as Message

function Says({
  children,
  cards,
  first = true,
  last = true,
}: {
  children?: ReactNode
  cards: ReactNode
  first?: boolean
  last?: boolean
}) {
  return (
    <BubbleRow
      messageId="lab"
      own={false}
      first={first}
      last={last}
      name={<span>Rune</span>}
      avatar={
        <AgentCreature creature={RUNE} size={38} still className="-m-[5px]" />
      }
      time="2:14 PM"
      bubble={children}
      cards={cards}
    />
  )
}

function Case({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <h2 className="font-medium text-[13px] text-muted-foreground">{title}</h2>
      <div className="rounded-2xl border border-border/70 bg-background py-4">
        {children}
      </div>
    </div>
  )
}

export function CardsPrototype() {
  const preview = {
    title: "Card update retry",
    where: "localhost:3000/retries · acme/billing · retry-after-update",
    picture: PICTURE,
    canView: true,
    unavailable: false,
    watching: [],
    merged: null,
    open: OPEN,
    onWake: noop,
  }
  const session = {
    title: "Retry after a card update",
    repo: "acme/billing",
    harness: "Claude Code",
    open: OPEN,
  }
  return (
    <div className="flex min-h-svh flex-col items-center bg-background px-6 py-16 text-foreground">
      <div className="flex w-full max-w-[776px] flex-col gap-8">
        <div className="flex flex-col gap-1.5">
          <h1 className="font-semibold text-xl">Cards under a bubble</h1>
          <p className="text-[14px] text-muted-foreground">
            What an agent hangs under its sentence in a chat, in each state.
          </p>
        </div>

        <Case title="Starts a session: working">
          <Says
            cards={
              <SessionCardView
                {...session}
                state="working"
                pullRequest={null}
              />
            }
          >
            That needs a code change. I started a session.
          </Says>
        </Case>
        <Case title="Starts a session: its turn ended, pull request open">
          <Says
            cards={
              <SessionCardView {...session} state="done" pullRequest={412} />
            }
          >
            Done. The PR is up and checks pass.
          </Says>
        </Case>
        <Case title="A session card first in the group, a bubble after it">
          <Says
            last={false}
            cards={
              <SessionCardView
                {...session}
                state="working"
                pullRequest={null}
              />
            }
          />
          <BubbleRow
            messageId="lab-after"
            own={false}
            first={false}
            last
            avatar={
              <AgentCreature
                creature={RUNE}
                size={38}
                still
                className="-m-[5px]"
              />
            }
            time="2:15 PM"
            bubble="I started a session for the retry job."
          />
        </Case>
        <Case title="Starts a session: ended">
          <Says
            cards={
              <SessionCardView {...session} state="ended" pullRequest={null} />
            }
          >
            That one is closed now.
          </Says>
        </Case>

        <Case title="The session line as the chat draws it (the real message row)">
          <MessageItem
            message={STARTED_LINE}
            layout="bubble"
            showHeader
            endsGroup
            currentUserId="lab-person"
          />
        </Case>

        <Case title="Shares a preview: live, with someone watching">
          <Says
            cards={
              <SessionPreviewCardView
                {...preview}
                state="live"
                watching={[
                  {
                    userId: "maya",
                    name: "Maya Kim",
                    color: "#a23951",
                    role: "watch",
                  },
                ]}
              />
            }
          >
            The new retry screen is running.
          </Says>
        </Case>
        <Case title="Shares a preview: waking">
          <Says cards={<SessionPreviewCardView {...preview} state="waking" />}>
            The new retry screen is running.
          </Says>
        </Case>
        <Case title="Shares a preview: asleep">
          <Says cards={<SessionPreviewCardView {...preview} state="asleep" />}>
            The new retry screen is running.
          </Says>
        </Case>
        <Case title="Shares a preview: ended">
          <Says
            cards={
              <SessionPreviewCardView
                {...preview}
                state="ended"
                merged={{ baseBranch: "dev", number: 412, at: "2026-12-09" }}
              />
            }
          >
            The new retry screen is running.
          </Says>
        </Case>

        <Case title="Needs you on its computer">
          <Says
            cards={
              <ComputerAskCard
                name="Rune"
                color="#8e5bff"
                state="awake"
                picture={null}
                sending={false}
                onOpen={noop}
                onDone={noop}
                onDismiss={noop}
              />
            }
          >
            Stripe wants a 2FA code. Can you enter it on my computer?
          </Says>
        </Case>
        <Case title="Needs you on its computer: the computer is asleep">
          <Says
            cards={
              <ComputerAskCard
                name="Rune"
                color="#8e5bff"
                state="asleep"
                picture={null}
                sending={false}
                onOpen={noop}
                onDone={noop}
                onDismiss={noop}
              />
            }
          >
            Stripe wants a 2FA code. Can you enter it on my computer?
          </Says>
        </Case>

        <Case title="Asks for GitHub access: the person asked">
          <Says
            cards={
              <GithubAskCard
                login="maya"
                linked
                available
                busy={false}
                onSettings={noop}
                onAnswer={noop}
                onConnect={noop}
              />
            }
          >
            The fix is ready. I can push it as you, if you allow that.
          </Says>
        </Case>
        <Case title="Asks for GitHub access: everyone else">
          <Says cards={<GithubAskWaiting name="Maya" />}>
            The fix is ready. I can push it as you, if you allow that.
          </Says>
        </Case>
      </div>
    </div>
  )
}
