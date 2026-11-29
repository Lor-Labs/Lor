import { createRouter } from "@/lib/helpers/app/create-app"
import * as handlers from "@/routes/v1/chats/handlers"
import * as routes from "@/routes/v1/chats/routes"

const chatsRouter = createRouter()
  .openapi(routes.listChats, handlers.listChats)
  .openapi(routes.getSessionsHome, handlers.getSessionsHome)
  .openapi(routes.updateChat, handlers.updateChat)
  .openapi(routes.archiveChat, handlers.archiveChat)
  .openapi(routes.unarchiveChat, handlers.unarchiveChat)
  .openapi(routes.listAgentMessages, handlers.listAgentMessages)
  .openapi(routes.listChatPeople, handlers.listChatPeople)
  .openapi(routes.addChatPeople, handlers.addChatPeople)
  .openapi(routes.removeChatPerson, handlers.removeChatPerson)

export default chatsRouter
