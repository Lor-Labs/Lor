import { resolveAgentCapabilities } from "./capabilities"
import { resolveWorkspaceGithub } from "./github"
import type { InstallationRepo } from "./providers/github"

export { listRepoBranches, repoBranchExists } from "./providers/github"

// The names become a folder path and git arguments, so `.` and `..` segments
// are refused (clone_repo can pass an unlisted name through).
export const REPO_FULL_NAME =
  /^(?!\.{1,2}\/)(?![A-Za-z0-9._-]+\/\.{1,2}$)[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/
const BRANCH = /^[A-Za-z0-9._/-]{1,200}$/

export function isSafeBranch(branch: string): boolean {
  return (
    BRANCH.test(branch) &&
    !branch.includes("..") &&
    !branch.startsWith("-") &&
    !branch.startsWith("/")
  )
}

type CodeRepo = { installationId: string; repo: InstallationRepo }

// Repos a person may start a code session on: every repo the workspace's
// GitHub installation lists. Tool profiles don't gate the repo picker; null:
// GitHub isn't connected.
export async function listCodeRepos(
  workspaceId: string
): Promise<string[] | null> {
  const github = await resolveWorkspaceGithub(workspaceId)
  if (!github) return null
  return github.repos
    .map((repo) => repo.fullName)
    .filter((name) => REPO_FULL_NAME.test(name))
}

// A code session a person starts: the workspace's GitHub installation lists
// the repo, whichever tool profile the session works with.
export async function githubCodeRepo(
  workspaceId: string,
  requested: string
): Promise<CodeRepo | null> {
  const github = await resolveWorkspaceGithub(workspaceId).catch(() => null)
  const want = requested.trim().toLowerCase()
  const repo = github?.repos.find((r) => r.fullName.toLowerCase() === want)
  if (!(github && repo && REPO_FULL_NAME.test(repo.fullName))) return null
  return { installationId: github.installationId, repo }
}

// A code session an agent starts (its tools, Act automations): the agent's
// tools, else the workspace default, must include clone_repo too.
export async function allowedCodeRepo(
  workspaceId: string,
  agentId: string | null,
  requested: string
): Promise<CodeRepo | null> {
  const grants = await resolveAgentCapabilities(agentId, workspaceId).catch(
    () => null
  )
  if (!grants?.connectorTools.includes("clone_repo")) return null
  return githubCodeRepo(workspaceId, requested)
}
