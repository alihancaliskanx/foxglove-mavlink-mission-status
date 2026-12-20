import { ExtensionContext } from "@foxglove/extension";

import { initMissionStatusPanel } from "./MissionStatusPanel";

export function activate(extensionContext: ExtensionContext): void {
  extensionContext.registerPanel({ name: "MAVLink Mission Status", initPanel: initMissionStatusPanel });
}
