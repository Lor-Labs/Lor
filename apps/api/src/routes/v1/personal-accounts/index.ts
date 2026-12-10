import { createRouter } from "@/lib/helpers/app/create-app"
import * as handlers from "@/routes/v1/personal-accounts/handlers"
import * as routes from "@/routes/v1/personal-accounts/routes"

const personalAccountsRouter = createRouter()
  .openapi(routes.getPersonalAccounts, handlers.getPersonalAccounts)
  .openapi(routes.startGithubAccountConnect, handlers.startGithubAccountConnect)
  .openapi(routes.connectGithubAccount, handlers.connectGithubAccount)
  .openapi(routes.disconnectGithubAccount, handlers.disconnectGithubAccount)
  .openapi(routes.updateGithubAccount, handlers.updateGithubAccount)
  .openapi(routes.answerGithubAccess, handlers.answerGithubAccess)
  .openapi(routes.answerPlanAccess, handlers.answerPlanAccess)
  .openapi(routes.getGithubAgentActivity, handlers.getGithubAgentActivity)
  .openapi(routes.connectClaudeAccount, handlers.connectClaudeAccount)
  .openapi(routes.replaceClaudeAccount, handlers.replaceClaudeAccount)
  .openapi(routes.disconnectClaudeAccount, handlers.disconnectClaudeAccount)
  .openapi(routes.connectChatgptAccount, handlers.connectChatgptAccount)
  .openapi(routes.disconnectChatgptAccount, handlers.disconnectChatgptAccount)

export default personalAccountsRouter
