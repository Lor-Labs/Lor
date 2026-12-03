import GithubIcon from "@hugeicons/core-free-icons/GithubIcon"
import Globe02Icon from "@hugeicons/core-free-icons/Globe02Icon"
import WebhookIcon from "@hugeicons/core-free-icons/WebhookIcon"
import { HugeiconsIcon } from "@hugeicons/react-native"
import { BETTERSTACK_TOOLS, POSTHOG_TOOLS } from "@repo/connectors"
import {
  ATTIO_LOGO_PATHS,
  ATTIO_LOGO_TRANSFORM,
  ATTIO_LOGO_VIEW_BOX,
} from "@repo/ui/lib/attio-logo"
import {
  BETTERSTACK_LOGO_PATHS,
  BETTERSTACK_LOGO_VIEW_BOX,
} from "@repo/ui/lib/betterstack-logo"
import { CIRCLEBACK_ICON_DATA_URI } from "@repo/ui/lib/circleback-logo"
import { GRANOLA_ICON_DATA_URI } from "@repo/ui/lib/granola-logo"
import {
  POSTHOG_LOGO_PATH,
  POSTHOG_LOGO_VIEW_BOX,
} from "@repo/ui/lib/posthog-logo"
import {
  RAILWAY_LOGO_PATH,
  RAILWAY_LOGO_VIEW_BOX,
} from "@repo/ui/lib/railway-logo"
import { Image } from "react-native"
import Svg, { G, Path } from "react-native-svg"

export type ConnectorKey =
  | "github"
  | "linear"
  | "datadog"
  | "attio"
  | "notion"
  | "cloudwatch"
  | "betterstack"
  | "granola"
  | "circleback"
  | "railway"
  | "posthog"
  | "webhook"

const CONNECTORS: Record<
  ConnectorKey,
  { host: RegExp; tools: readonly string[] }
> = {
  github: {
    host: /(^|\.)github\.com$/i,
    tools: ["search_github", "fetch_github"],
  },
  linear: {
    host: /(^|\.)linear\.app$/i,
    tools: [
      "search_linear",
      "list_linear_issues",
      "fetch_linear",
      "create_linear_issue",
      "comment_linear",
      "update_linear_issue",
    ],
  },
  datadog: {
    host: /(^|\.)datadoghq\.(com|eu)$/i,
    tools: ["search_datadog_logs", "analyze_datadog_logs"],
  },
  attio: {
    host: /(^|\.)attio\.com$/i,
    tools: [
      "search_attio",
      "fetch_attio_record",
      "query_attio",
      "fetch_attio_activity",
      "create_attio_record",
      "update_attio_record",
      "create_attio_list_entry",
      "update_attio_list_entry",
      "create_attio_note",
      "create_attio_task",
      "update_attio_task",
    ],
  },
  notion: {
    host: /(^|\.)notion\.(so|site|com)$/i,
    tools: [
      "search_notion",
      "fetch_notion_page",
      "query_notion_data_source",
      "list_notion_users",
      "create_notion_page",
      "append_notion_content",
      "edit_notion_content",
      "update_notion_properties",
      "add_notion_comment",
    ],
  },
  cloudwatch: {
    host: /(^|\.)console\.aws\.amazon\.com$/i,
    tools: [
      "list_cloudwatch_log_groups",
      "search_cloudwatch_logs",
      "list_cloudwatch_metrics",
      "get_cloudwatch_metrics",
    ],
  },
  betterstack: {
    host: /(^|\.)betterstack\.com$/i,
    tools: BETTERSTACK_TOOLS.map((tool) => tool.name),
  },
  granola: {
    host: /(^|\.)granola\.ai$/i,
    tools: [
      "search_granola_meetings",
      "get_granola_meeting",
      "get_granola_transcript",
    ],
  },
  circleback: {
    host: /(^|\.)circleback\.ai$/i,
    tools: [
      "search_circleback_meetings",
      "get_circleback_meeting",
      "get_circleback_transcript",
      "list_circleback_action_items",
    ],
  },
  // Not railway.app: *.up.railway.app are the team's own deployed apps.
  railway: {
    host: /(^|\.)railway\.com$/i,
    tools: [
      "list_railway_projects",
      "list_railway_services",
      "list_railway_deployments",
      "get_railway_logs",
      "restart_railway_service",
      "redeploy_railway_service",
      "rollback_railway_deployment",
    ],
  },
  posthog: {
    host: /(^|\.)posthog\.com$/i,
    tools: POSTHOG_TOOLS.map((tool) => tool.name),
  },
  // BYO inbound webhooks have no agent tools or URL host.
  webhook: {
    host: /$^/,
    tools: [],
  },
}

const connectorKeys = Object.keys(CONNECTORS) as ConnectorKey[]

export function connectorForTool(toolName: string): ConnectorKey | null {
  return (
    connectorKeys.find((key) => CONNECTORS[key].tools.includes(toolName)) ??
    null
  )
}

export function connectorForName(name?: string | null): ConnectorKey | null {
  if (!name) return null
  const normalized = name.toLowerCase().replaceAll(" ", "")
  return connectorKeys.find((key) => key === normalized) ?? null
}

export function connectorForUrl(url?: string): ConnectorKey | null {
  if (!url) return null
  try {
    const host = new URL(url).hostname
    return connectorKeys.find((key) => CONNECTORS[key].host.test(host)) ?? null
  } catch {
    return null
  }
}

export function ConnectorIcon({
  connector,
  color,
  size = 16,
}: {
  // Null = a built-in capability with no connector (web) — wears the globe.
  connector: ConnectorKey | null
  color: string
  size?: number
}) {
  if (connector === null) {
    return <HugeiconsIcon color={color} icon={Globe02Icon} size={size} />
  }
  if (connector === "webhook") {
    return <HugeiconsIcon color={color} icon={WebhookIcon} size={size} />
  }
  if (connector === "betterstack") {
    return (
      <Svg
        accessibilityLabel="Better Stack"
        height={size}
        viewBox={BETTERSTACK_LOGO_VIEW_BOX}
        width={size}
      >
        {BETTERSTACK_LOGO_PATHS.map((path) => (
          <Path d={path} fill={color} key={path} />
        ))}
      </Svg>
    )
  }
  if (connector === "railway") {
    return (
      <Svg
        accessibilityLabel="Railway"
        height={size}
        viewBox={RAILWAY_LOGO_VIEW_BOX}
        width={size}
      >
        <Path d={RAILWAY_LOGO_PATH} fill={color} />
      </Svg>
    )
  }
  if (connector === "posthog") {
    return (
      <Svg
        accessibilityLabel="PostHog"
        height={size}
        viewBox={POSTHOG_LOGO_VIEW_BOX}
        width={size}
      >
        <Path d={POSTHOG_LOGO_PATH} fill={color} />
      </Svg>
    )
  }
  // In color, as Granola's own app icon; ignores `color`.
  if (connector === "granola") {
    return (
      <Image
        accessibilityLabel="Granola"
        source={{ uri: GRANOLA_ICON_DATA_URI }}
        style={{ height: size, width: size }}
      />
    )
  }
  // In color, as Circleback's own icon; ignores `color`.
  if (connector === "circleback") {
    return (
      <Image
        accessibilityLabel="Circleback"
        source={{ uri: CIRCLEBACK_ICON_DATA_URI }}
        style={{ height: size, width: size }}
      />
    )
  }
  if (connector === "github") {
    return <HugeiconsIcon color={color} icon={GithubIcon} size={size} />
  }
  if (connector === "linear") {
    return (
      <Svg height={size} viewBox="0 0 100 100" width={size}>
        <Path
          d="M1.22541 61.5228c-.2225-.9485.90748-1.5459 1.59638-.857L39.3342 97.1782c.6889.6889.0915 1.8189-.857 1.5964C20.0515 94.4522 5.54779 79.9485 1.22541 61.5228ZM.00189135 46.8891c-.01764375.2833.08887215.5599.28957165.7606L52.3503 99.7085c.2007.2007.4773.3075.7606.2896 2.3692-.1476 4.6938-.46 6.9624-.9259.7645-.157 1.0301-1.0963.4782-1.6481L2.57595 39.4485c-.55186-.5519-1.49117-.2863-1.648174.4782-.465915 2.2686-.77832 4.5932-.92588465 6.9624ZM4.21093 29.7054c-.16649.3738-.08169.8106.20765 1.1l64.77602 64.776c.2894.2894.7262.3742 1.1.2077 1.7861-.7956 3.5171-1.6927 5.1855-2.684.5521-.328.6373-1.0867.1832-1.5407L8.43566 24.3367c-.45409-.4541-1.21271-.3689-1.54074.1832-.99132 1.6684-1.88843 3.3994-2.68399 5.1855ZM12.6587 18.074c-.3701-.3701-.393-.9637-.0443-1.3541C21.7795 6.45931 35.1114 0 49.9519 0 77.5927 0 100 22.4073 100 50.0481c0 14.8405-6.4593 28.1724-16.7199 37.3375-.3903.3487-.984.3258-1.3542-.0443L12.6587 18.074Z"
          fill={color}
        />
      </Svg>
    )
  }
  if (connector === "attio") {
    return (
      <Svg height={size} viewBox={ATTIO_LOGO_VIEW_BOX} width={size}>
        <G fill={color} transform={ATTIO_LOGO_TRANSFORM}>
          {ATTIO_LOGO_PATHS.map((path) => (
            <Path d={path} key={path} />
          ))}
        </G>
      </Svg>
    )
  }
  if (connector === "notion") {
    return (
      <Svg height={size} viewBox="0 0 256 268" width={size}>
        <Path
          d="M164.09.608 16.092 11.538C4.155 12.573 0 20.374 0 29.726v162.245c0 7.284 2.585 13.516 8.826 21.843l34.789 45.237c5.715 7.284 10.912 8.844 21.825 8.327l171.864-10.404c14.532-1.035 18.696-7.801 18.696-19.24V55.207c0-5.911-2.336-7.614-9.21-12.66l-1.185-.856L198.37 8.409C186.94.1 182.27-.952 164.09.608ZM69.327 52.22c-14.033.945-17.216 1.159-25.186-5.323L23.876 30.778c-2.06-2.086-1.026-4.69 4.163-5.207l142.274-10.395c11.947-1.043 18.17 3.12 22.842 6.758l24.401 17.68c1.043.525 3.638 3.637.517 3.637L71.146 52.095l-1.819.125Zm-16.36 183.954V81.222c0-6.767 2.077-9.887 8.3-10.413L230.02 60.93c5.724-.517 8.31 3.12 8.31 9.879v153.917c0 6.767-1.044 12.49-10.387 13.008l-161.487 9.361c-9.343.517-13.489-2.594-13.489-10.921ZM212.377 89.53c1.034 4.681 0 9.362-4.681 9.897l-7.783 1.542v114.404c-6.758 3.637-12.981 5.715-18.18 5.715-8.308 0-10.386-2.604-16.609-10.396l-50.898-80.079v77.476l16.1 3.646s0 9.362-12.989 9.362l-35.814 2.077c-1.043-2.086 0-7.284 3.63-8.318l9.351-2.595V109.823l-12.98-1.052c-1.044-4.68 1.55-11.439 8.826-11.965l38.426-2.585 52.958 81.113v-71.76l-13.498-1.552c-1.043-5.733 3.111-9.896 8.3-10.404l35.84-2.087Z"
          fill={color}
        />
      </Svg>
    )
  }
  if (connector === "cloudwatch") {
    // The CloudWatch glyph from @repo/ui's aws-cloudwatch logo, minus the
    // brand-pink tile, so it inherits the passed color like the other marks.
    return (
      <Svg height={size} viewBox="0 0 80 80" width={size}>
        <Path
          d="M55.0592315,46.7773707 C55.0592315,42.8680281 51.8575588,39.6876305 47.9220646,39.6876305 C43.9865705,39.6876305 40.785903,42.8680281 40.785903,46.7773707 C40.785903,50.6867133 43.9865705,53.8671108 47.9220646,53.8671108 C51.8575588,53.8671108 55.0592315,50.6867133 55.0592315,46.7773707 M57.0697011,46.7773707 C57.0697011,51.7881194 52.9663327,55.8642207 47.9220646,55.8642207 C42.8788018,55.8642207 38.7754334,51.7881194 38.7754334,46.7773707 C38.7754334,41.7666219 42.8788018,37.6905206 47.9220646,37.6905206 C52.9663327,37.6905206 57.0697011,41.7666219 57.0697011,46.7773707 M65.5096522,60.4735504 L58.5011554,54.2026253 C57.9352082,54.9944794 57.2808004,55.7174332 56.5540156,56.3634982 L63.5524601,62.6334248 C64.1495696,63.1686502 65.0784065,63.1187225 65.6182176,62.5255808 C66.155013,61.9324392 66.1067617,61.010773 65.5096522,60.4735504 M47.9220646,57.6616197 C53.9645309,57.6616197 58.8801289,52.7786859 58.8801289,46.7773707 C58.8801289,40.7750569 53.9645309,35.8931217 47.9220646,35.8931217 C41.8806036,35.8931217 36.9650056,40.7750569 36.9650056,46.7773707 C36.9650056,52.7786859 41.8806036,57.6616197 47.9220646,57.6616197 M67.1119965,63.8626459 C66.4264264,64.6165549 65.47849,65 64.5285431,65 C63.7002296,65 62.8699057,64.708422 62.207456,64.1172774 L54.9305615,57.5987107 C52.9070239,58.8968321 50.505518,59.6587296 47.9220646,59.6587296 C40.7718297,59.6587296 34.9545361,53.8800921 34.9545361,46.7773707 C34.9545361,39.6746493 40.7718297,33.8960118 47.9220646,33.8960118 C55.0733048,33.8960118 60.8905985,39.6746493 60.8905985,46.7773707 C60.8905985,48.8154213 60.3990387,50.7366411 59.5465996,52.4511599 L66.8556616,58.9906963 C68.2750531,60.265851 68.3896499,62.4496907 67.1119965,63.8626459 M21.2803274,29.392529 C21.2803274,29.9117776 21.3124949,30.429029 21.3738143,30.9293051 C21.4089975,31.2138932 21.3205368,31.4984814 21.1295422,31.7131707 C20.9777518,31.8839236 20.7736891,31.9967603 20.550527,32.0347054 C18.0786547,32.6687878 14.0104695,34.5880104 14.0104695,40.3456782 C14.0104695,44.6933865 16.4240382,47.0929141 18.4495863,48.3411077 C19.1411878,48.7744806 19.9594489,49.0051468 20.8229456,49.0141338 L32.9450717,49.0251179 L32.9430613,51.0222278 L20.811888,51.0112437 C19.5664021,50.9982625 18.384246,50.6607509 17.3840374,50.0346569 C15.3765836,48.7974474 12,45.8896553 12,40.3456782 C12,33.66235 16.5999543,31.191925 19.3000149,30.319188 C19.2799102,30.0116331 19.2698579,29.702081 19.2698579,29.392529 C19.2698579,23.9324305 22.9982737,18.2696254 27.9420183,16.2215892 C33.7241287,13.8150717 39.8500294,15.0083449 44.3263399,19.4109737 C45.7135638,20.7749998 46.8545053,22.4316024 47.7300648,24.3478294 C48.9061895,23.3802296 50.355738,22.8460027 51.8836949,22.8460027 C54.8863312,22.8460027 58.2659305,25.1097268 58.8680661,30.0605622 C61.6797078,30.7046302 67.6206453,32.9553731 67.6206453,40.422567 C67.6206453,43.4042521 66.6797455,45.8666886 64.8230769,47.7419748 L63.3896121,46.3410022 C64.8632863,44.8531553 65.6101757,42.8620367 65.6101757,40.422567 C65.6101757,33.891019 60.1055101,32.2663701 57.737177,31.8719409 C57.4677741,31.827006 57.2295334,31.6752256 57.0757325,31.4515493 C56.9259525,31.2358614 56.8686541,30.9712444 56.9138897,30.7146157 C56.5851779,26.6604826 54.1605516,24.8431126 51.8836949,24.8431126 C50.4472144,24.8431126 49.1001998,25.5381069 48.1874466,26.7503526 C47.9652897,27.0439277 47.6044105,27.193711 47.2344841,27.139789 C46.8695838,27.085867 46.5629872,26.8362283 46.4373329,26.4917268 C45.6140456,24.2260057 44.4278686,22.3207628 42.9119745,20.8309188 C39.0327735,17.0154404 33.7281496,15.9809374 28.7170543,18.0649216 C24.5463352,19.7924217 21.2803274,24.7672224 21.2803274,29.392529"
          fill={color}
        />
      </Svg>
    )
  }
  return (
    <Svg height={size} viewBox="0 0 24 24" width={size}>
      <Path
        d="M19.57 17.04l-1.997-1.316-1.665 2.782-1.937-.567-1.706 2.604.087.82 9.274-1.71-.538-5.794zm-8.649-2.498l1.488-.204c.241.108.409.15.697.223.45.117.97.23 1.741-.16.18-.088.553-.43.704-.625l6.096-1.106.622 7.527-10.444 1.882zm11.325-2.712l-.602.115L20.488 0 .789 2.285l2.427 19.693 2.306-.334c-.184-.263-.471-.581-.96-.989-.68-.564-.44-1.522-.039-2.127.53-1.022 3.26-2.322 3.106-3.956-.056-.594-.15-1.368-.702-1.898-.02.22.017.432.017.432s-.227-.289-.34-.683c-.112-.15-.2-.199-.319-.4-.085.233-.073.503-.073.503s-.186-.437-.216-.807c-.11.166-.137.48-.137.48s-.241-.69-.186-1.062c-.11-.323-.436-.965-.343-2.424.6.421 1.924.321 2.44-.439.171-.251.288-.939-.086-2.293-.24-.868-.835-2.16-1.066-2.651l-.028.02c.122.395.374 1.223.47 1.625.293 1.218.372 1.642.234 2.204-.116.488-.397.808-1.107 1.165-.71.358-1.653-.514-1.713-.562-.69-.55-1.224-1.447-1.284-1.883-.062-.477.275-.763.445-1.153-.243.07-.514.192-.514.192s.323-.334.722-.624c.165-.109.262-.178.436-.323a9.762 9.762 0 0 0-.456.003s.42-.227.855-.392c-.318-.014-.623-.003-.623-.003s.937-.419 1.678-.727c.509-.208 1.006-.147 1.286.257.367.53.752.817 1.569.996.501-.223.653-.337 1.284-.509.554-.61.99-.688.99-.688s-.216.198-.274.51c.314-.249.66-.455.66-.455s-.134.164-.259.426l.03.043c.366-.22.797-.394.797-.394s-.123.156-.268.358c.277-.002.838.012 1.056.037 1.285.028 1.552-1.374 2.045-1.55.618-.22.894-.353 1.947.68.903.888 1.609 2.477 1.259 2.833-.294.295-.874-.115-1.516-.916a3.466 3.466 0 0 1-.716-1.562 1.533 1.533 0 0 0-.497-.85s.23.51.23.96c0 .246.03 1.165.424 1.68-.039.076-.057.374-.1.43-.458-.554-1.443-.95-1.604-1.067.544.445 1.793 1.468 2.273 2.449.453.927.186 1.777.416 1.997.065.063.976 1.197 1.15 1.767.306.994.019 2.038-.381 2.685l-1.117.174c-.163-.045-.273-.068-.42-.153.08-.143.241-.5.243-.572l-.063-.111c-.348.492-.93.97-1.414 1.245-.633.359-1.363.304-1.838.156-1.348-.415-2.623-1.327-2.93-1.566 0 0-.01.191.048.234.34.383 1.119 1.077 1.872 1.56l-1.605.177.759 5.908c-.337.048-.39.071-.757.124-.325-1.147-.946-1.895-1.624-2.332-.599-.384-1.424-.47-2.214-.314l-.05.059a2.851 2.851 0 0 1 1.863.444c.654.413 1.181 1.481 1.375 2.124.248.822.42 1.7-.248 2.632-.476.662-1.864 1.028-2.986.237.3.481.705.876 1.25.95.809.11 1.577-.03 2.106-.574.452-.464.69-1.434.628-2.456l.714-.104.258 1.834 11.827-1.424z"
        fill={color}
      />
    </Svg>
  )
}
