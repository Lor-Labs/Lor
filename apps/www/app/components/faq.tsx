import { MinusSignIcon, PlusSignIcon } from "@hugeicons/core-free-icons"
import { HugeiconsIcon } from "@hugeicons/react"
import { BOX_USD_PER_HOUR, PLAN } from "@/app/lib/pricing"
import { SIGNUP_OPEN } from "@/app/lib/signup"

const QUESTIONS = [
  {
    question: "Is this only for engineering teams?",
    answer:
      "No. An agent is a brief and a set of tools. Give one Discord and your docs and it answers customers. Give one your CRM and call notes and it keeps the pipeline moving. Give one GitHub and it ships fixes on a branch.",
  },
  {
    question: "How is this different from a coding agent in my terminal?",
    answer:
      "A coding agent in your terminal works for one person, on their laptop, while they watch. Lor's agents work for the whole team on their own cloud machines. They pick up alerts, schedules and mentions, remember what the team told them, and when the job is code they start Claude Code or Codex themselves and hand you the pull request.",
  },
  {
    question: "Do we have to move our team chat to Lor?",
    answer:
      "No. Add your agents to the Slack or Discord channels your team already uses, or talk to them in Lor's own chats. It is the same agent in every place, with the same memory.",
  },
  {
    question: "What can an agent do on its computer?",
    answer:
      "Anything a person can do at a desktop with Chrome and a terminal: sign in to a website, download an invoice, fill in a form, run a script. You can watch it live and take control at any time. It sleeps when it is idle and keeps its files and logins.",
  },
  {
    question: "Can an agent push to main or merge its own pull request?",
    answer:
      "No. An agent works on a branch of its own and opens a pull request for a person to review. It never merges and never force-pushes, and it only pushes when someone has switched that on for their GitHub account or for the workspace.",
  },
  {
    question: "Which models does it run on, and who pays for them?",
    answer: `You pick a model for each agent. Pay with Lor credits at the provider's price plus ${PLAN.aiMarginPercent}%, or bring your own Anthropic, OpenAI, Azure OpenAI, Google Vertex AI or AWS Bedrock key for a ${PLAN.ownKeyFeePercent}% fee. Claude Code and Codex can run on your own Claude or ChatGPT plan.`,
  },
  {
    question: "What does it cost?",
    answer: `$${PLAN.priceUsd} a month for the workspace, with up to ${PLAN.people} people and as many agents as you need. That includes ${PLAN.credits.toLocaleString("en-US")} credits of usage, and a credit is one cent. Past that you pay for what your agents use: $${BOX_USD_PER_HOUR} an hour of computer time, and AI at the provider's price plus ${PLAN.aiMarginPercent}%.`,
  },
  ...(SIGNUP_OPEN
    ? []
    : [
        {
          question: "When can we try it?",
          answer:
            "Lor is in private beta. Join the waitlist and we will invite teams in order, and email you when it is your turn.",
        },
      ]),
]

export function FAQ() {
  return (
    <section
      id="faq"
      aria-labelledby="faq-heading"
      className="scroll-mt-8 px-5 pt-28 sm:px-8 md:pt-40"
    >
      <div className="mx-auto flex max-w-[1240px] flex-col gap-10 lg:flex-row lg:items-start lg:justify-between lg:gap-20">
        <div className="flex flex-col gap-4 lg:w-[440px] lg:shrink-0">
          <p className="text-[#8F8B85] text-[14px] leading-[18px]">FAQ</p>
          <h2
            id="faq-heading"
            className="text-balance font-medium text-[#F2F0EC] text-[clamp(2.25rem,3.4vw,3rem)] leading-[1.08] tracking-[-0.04em]"
          >
            Frequently asked questions.
          </h2>
        </div>
        <div className="flex-1 border-[#211F1D] border-t">
          {QUESTIONS.map(({ question, answer }, index) => (
            <details
              key={question}
              open={index === 0}
              className="group border-[#211F1D] border-b py-[22px]"
            >
              <summary className="flex cursor-pointer list-none items-center justify-between gap-6 font-medium text-[#F2F0EC] text-[18px] leading-[22px] tracking-[-0.01em] focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-agent focus-visible:outline-offset-4 [&::-webkit-details-marker]:hidden">
                {question}
                <HugeiconsIcon
                  icon={PlusSignIcon}
                  size={16}
                  strokeWidth={2}
                  className="shrink-0 text-[#8F8B85] group-open:hidden"
                />
                <HugeiconsIcon
                  icon={MinusSignIcon}
                  size={16}
                  strokeWidth={2}
                  className="hidden shrink-0 text-[#8F8B85] group-open:block"
                />
              </summary>
              <p className="mt-2.5 max-w-[600px] text-pretty text-[#A19D96] text-[16px] leading-[26px]">
                {answer}
              </p>
            </details>
          ))}
        </div>
      </div>
    </section>
  )
}
