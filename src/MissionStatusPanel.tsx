import {
  Immutable,
  MessageEvent,
  PanelExtensionContext,
  SettingsTreeAction,
  Topic,
} from "@foxglove/extension";
import {
  ReactElement,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createRoot } from "react-dom/client";

type PanelConfig = {
  prefix: string;
  missionTopic: string;
  diagnosticsTopic: string;
};

type MissionState = {
  seq?: number;
  total?: number;
  wpDistM?: number;
  xtrackErrorM?: number;
  targetBearingDeg?: number;
  navBearingDeg?: number;
  altErrorM?: number;
  hasMissionData: boolean;
  parseError?: string;
  armed?: boolean;
  mode?: string;
  diagVehicleName?: string;
};

type ResolvedTopics = {
  prefix: string;
  vehicleName: string;
  mission: string;
  diagnostics: string;
};

const DEFAULT_CONFIG: PanelConfig = {
  prefix: "",
  missionTopic: "",
  diagnosticsTopic: "",
};

const INITIAL_STATE: MissionState = {
  hasMissionData: false,
};

const XTRACK_LIMIT_M = 5;

const FONT_SANS = "system-ui, -apple-system, sans-serif";
const FONT_MONO = "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value != undefined;
}

function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) {
      return parsed;
    }
  }
  return undefined;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function normalizePrefix(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (trimmed === "") {
    return "";
  }
  return trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
}

function detectPrefixFromTopics(topics: Immutable<Topic[]> | undefined): string {
  if (!topics || topics.length === 0) {
    return "";
  }

  for (const topic of topics) {
    if (topic.name.endsWith("/mav/mission")) {
      return topic.name.slice(0, -"/mav/mission".length);
    }
  }

  for (const topic of topics) {
    if (topic.name.endsWith("/odometry")) {
      return topic.name.slice(0, -"/odometry".length);
    }
  }

  return "";
}

function resolveTopics(
  config: PanelConfig,
  topics: Immutable<Topic[]> | undefined,
): ResolvedTopics {
  const configuredPrefix = normalizePrefix(config.prefix);
  const detectedPrefix = configuredPrefix !== "" ? configuredPrefix : detectPrefixFromTopics(topics);
  const prefix = normalizePrefix(detectedPrefix);
  const vehicleName = prefix.replace(/^\/+/, "");

  const joinPrefix = (suffix: string): string => (prefix !== "" ? `${prefix}${suffix}` : suffix);

  return {
    prefix,
    vehicleName,
    mission:
      config.missionTopic.trim() !== "" ? config.missionTopic.trim() : joinPrefix("/mav/mission"),
    diagnostics:
      config.diagnosticsTopic.trim() !== "" ? config.diagnosticsTopic.trim() : "/diagnostics",
  };
}

function readConfig(initialState: unknown): PanelConfig {
  if (!isRecord(initialState)) {
    return { ...DEFAULT_CONFIG };
  }
  return {
    prefix: typeof initialState.prefix === "string" ? initialState.prefix : "",
    missionTopic: typeof initialState.missionTopic === "string" ? initialState.missionTopic : "",
    diagnosticsTopic:
      typeof initialState.diagnosticsTopic === "string" ? initialState.diagnosticsTopic : "",
  };
}

function parseArmed(value: string): boolean | undefined {
  const normalized = value.trim().toLowerCase();
  if (normalized === "true" || normalized === "1" || normalized === "yes" || normalized === "armed") {
    return true;
  }
  if (
    normalized === "false" ||
    normalized === "0" ||
    normalized === "no" ||
    normalized === "disarmed"
  ) {
    return false;
  }
  return undefined;
}

function normalizeBearing(deg: number): number {
  return ((deg % 360) + 360) % 360;
}

function wrapDeltaDeg(deg: number): number {
  const wrapped = ((((deg + 180) % 360) + 360) % 360) - 180;
  return Object.is(wrapped, -0) ? 0 : wrapped;
}

function formatNumber(value: number | undefined, decimals: number): string {
  if (value == undefined || !Number.isFinite(value)) {
    return "---";
  }
  return value.toFixed(decimals);
}

function formatSigned(value: number | undefined, decimals: number): string {
  if (value == undefined || !Number.isFinite(value)) {
    return "---";
  }
  const rounded = Number(value.toFixed(decimals));
  const normalized = Object.is(rounded, -0) ? 0 : rounded;
  const sign = normalized >= 0 ? "+" : "";
  return `${sign}${normalized.toFixed(decimals)}`;
}

function formatBearing(value: number | undefined): string {
  if (value == undefined || !Number.isFinite(value)) {
    return "---";
  }
  const normalized = normalizeBearing(value);
  const rounded = Number(normalized.toFixed(1));
  const wrapped = rounded >= 360 ? 0 : rounded;
  return wrapped.toFixed(1).padStart(5, "0");
}

function processMessages(
  prev: MissionState,
  frame: readonly MessageEvent[],
  resolved: ResolvedTopics,
): MissionState {
  if (frame.length === 0) {
    return prev;
  }

  let next = prev;
  const ensureCopy = (): MissionState => {
    if (next === prev) {
      next = { ...prev };
    }
    return next;
  };

  for (const event of frame) {
    const msg = event.message;
    if (!isRecord(msg)) {
      continue;
    }

    if (event.topic === resolved.mission) {
      let payload: unknown;
      if (typeof msg.data === "string") {
        const raw = msg.data.trim();
        if (raw === "") {
          continue;
        }
        try {
          payload = JSON.parse(raw);
        } catch {
          const updated = ensureCopy();
          updated.parseError = "Invalid mission JSON payload";
          continue;
        }
      } else if (isRecord(msg.data)) {
        payload = msg.data;
      } else {
        payload = msg;
      }

      if (!isRecord(payload)) {
        const updated = ensureCopy();
        updated.parseError = "Mission payload is not an object";
        continue;
      }

      const updated = ensureCopy();
      updated.hasMissionData = true;
      updated.parseError = undefined;

      const seq = asFiniteNumber(payload.seq);
      if (seq != undefined) {
        updated.seq = Math.trunc(seq);
      }

      const total = asFiniteNumber(payload.total);
      if (total != undefined) {
        updated.total = Math.max(0, Math.trunc(total));
      }

      const wpDistM = asFiniteNumber(payload.wp_dist_m);
      if (wpDistM != undefined) {
        updated.wpDistM = wpDistM;
      }

      const xtrackErrorM = asFiniteNumber(payload.xtrack_error_m);
      if (xtrackErrorM != undefined) {
        updated.xtrackErrorM = xtrackErrorM;
      }

      const targetBearingDeg = asFiniteNumber(payload.target_bearing_deg);
      if (targetBearingDeg != undefined) {
        updated.targetBearingDeg = targetBearingDeg;
      }

      const navBearingDeg = asFiniteNumber(payload.nav_bearing_deg);
      if (navBearingDeg != undefined) {
        updated.navBearingDeg = navBearingDeg;
      }

      const altErrorM = asFiniteNumber(payload.alt_error_m);
      if (altErrorM != undefined) {
        updated.altErrorM = altErrorM;
      }
      continue;
    }

    if (event.topic === resolved.diagnostics) {
      const statusList: unknown[] | undefined = Array.isArray(msg.status) ? msg.status : undefined;
      if (!statusList || statusList.length === 0) {
        continue;
      }

      const targetName = resolved.vehicleName.toLowerCase();
      let matched: Record<string, unknown> | undefined;
      if (targetName !== "") {
        for (const item of statusList) {
          if (
            isRecord(item) &&
            typeof item.name === "string" &&
            item.name.toLowerCase().includes(targetName)
          ) {
            matched = item;
            break;
          }
        }
      }
      if (!matched) {
        const first = statusList[0];
        if (isRecord(first)) {
          matched = first;
        }
      }

      if (!matched) {
        continue;
      }

      const updated = ensureCopy();
      if (typeof matched.name === "string" && matched.name.trim() !== "") {
        updated.diagVehicleName = matched.name.trim();
      }

      const values: unknown[] = Array.isArray(matched.values) ? matched.values : [];
      for (const kv of values) {
        if (!isRecord(kv) || typeof kv.key !== "string" || typeof kv.value !== "string") {
          continue;
        }
        const key = kv.key.trim().toLowerCase();
        const val = kv.value.trim();

        if (key === "armed") {
          const parsed = parseArmed(val);
          if (parsed != undefined) {
            updated.armed = parsed;
          }
        } else if (key === "mode") {
          if (val !== "") {
            updated.mode = val;
          }
        }
      }
    }
  }

  return next;
}

function MetricCell({
  label,
  value,
  unit,
  valueColor = "#e4e4e7",
}: {
  label: string;
  value: string;
  unit?: string;
  valueColor?: string;
}): ReactElement {
  return (
    <div
      style={{
        backgroundColor: "#1b1b22",
        border: "1px solid #2d2d36",
        borderRadius: 3,
        padding: "6px 8px",
        minWidth: 0,
        overflow: "hidden",
        display: "flex",
        flexDirection: "column",
        gap: 2,
      }}
    >
      <span
        style={{
          fontFamily: FONT_SANS,
          fontSize: 10,
          fontWeight: 600,
          color: "#8e8e98",
          letterSpacing: "0.05em",
          lineHeight: "13px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {label}
      </span>
      <span
        style={{
          fontFamily: FONT_MONO,
          fontVariantNumeric: "tabular-nums",
          fontSize: 14,
          fontWeight: 600,
          color: valueColor,
          lineHeight: "18px",
          whiteSpace: "nowrap",
          overflow: "hidden",
          textOverflow: "ellipsis",
        }}
      >
        {value}
        {unit != undefined && (
          <span
            style={{
              fontFamily: FONT_SANS,
              fontSize: 10,
              fontWeight: 400,
              color: "#8e8e98",
              marginLeft: 3,
            }}
          >
            {unit}
          </span>
        )}
      </span>
    </div>
  );
}

function MissionStatusPanel({ context }: { context: PanelExtensionContext }): ReactElement {
  const [config, setConfig] = useState<PanelConfig>(() => readConfig(context.initialState));
  const [topics, setTopics] = useState<Immutable<Topic[]> | undefined>();
  const [state, setState] = useState<MissionState>(INITIAL_STATE);
  const [renderDone, setRenderDone] = useState<(() => void) | undefined>();

  const resolvedTopics = useMemo(() => resolveTopics(config, topics), [config, topics]);
  const resolvedRef = useRef<ResolvedTopics>(resolvedTopics);
  resolvedRef.current = resolvedTopics;

  const settingsActionHandler = useCallback(
    (action: SettingsTreeAction) => {
      if (action.action !== "update") {
        return;
      }
      const field = action.payload.path[1];
      if (typeof field !== "string" || action.payload.input !== "string") {
        return;
      }
      const nextValue = action.payload.value ?? "";
      setConfig((prev) => {
        if (!(field in prev)) {
          return prev;
        }
        const updated: PanelConfig = { ...prev, [field]: nextValue };
        context.saveState(updated);
        return updated;
      });
    },
    [context],
  );

  useEffect(() => {
    context.updatePanelSettingsEditor({
      actionHandler: settingsActionHandler,
      nodes: {
        general: {
          label: "Vehicle",
          fields: {
            prefix: {
              label: "Topic prefix",
              input: "string",
              value: config.prefix,
              placeholder: "Auto-detect (e.g. /usv)",
              help: "Leave empty to auto-detect from */mav/mission or */odometry.",
            },
          },
        },
        topics: {
          label: "Topics",
          defaultExpansionState: "collapsed",
          fields: {
            missionTopic: {
              label: "Mission topic",
              input: "string",
              value: config.missionTopic,
              placeholder: resolvedTopics.mission,
              help: "std_msgs/msg/String JSON payload.",
            },
            diagnosticsTopic: {
              label: "Diagnostics topic",
              input: "string",
              value: config.diagnosticsTopic,
              placeholder: resolvedTopics.diagnostics,
            },
          },
        },
      },
    });
  }, [config, context, resolvedTopics, settingsActionHandler]);

  const subscriptionList = useMemo(() => {
    const unique = new Set<string>([resolvedTopics.mission, resolvedTopics.diagnostics]);
    return Array.from(unique).filter((t) => t !== "");
  }, [resolvedTopics.mission, resolvedTopics.diagnostics]);

  useEffect(() => {
    context.subscribe(subscriptionList.map((topic) => ({ topic })));
    setState(INITIAL_STATE);
  }, [context, subscriptionList]);

  useLayoutEffect(() => {
    context.onRender = (renderState, done) => {
      setRenderDone(() => done);

      if (renderState.topics != undefined) {
        setTopics(renderState.topics);
      }

      if (renderState.currentFrame && renderState.currentFrame.length > 0) {
        const frame = renderState.currentFrame;
        setState((prev) => processMessages(prev, frame, resolvedRef.current));
      }
    };

    context.watch("topics");
    context.watch("currentFrame");
  }, [context]);

  useEffect(() => {
    renderDone?.();
  }, [renderDone]);

  const vehicleDisplay = (
    resolvedTopics.vehicleName !== ""
      ? resolvedTopics.vehicleName
      : state.diagVehicleName ?? "VEHICLE"
  ).toUpperCase();

  const armedLabel =
    state.armed === true ? "ARMED" : state.armed === false ? "DISARMED" : "NO LINK";
  const armedColor =
    state.armed === true ? "#4caf50" : state.armed === false ? "#8e8e98" : "#d9534f";

  const modeLabel = (state.mode ?? "---").toUpperCase();

  const total = state.total;
  const hasTotal = total != undefined && total > 0;
  const wpText =
    state.seq != undefined
      ? hasTotal
        ? `WP ${state.seq} / ${total}`
        : `WP ${state.seq}`
      : hasTotal
        ? `WP --- / ${total}`
        : "WP ---";

  const progressPct =
    hasTotal && state.seq != undefined ? clamp((state.seq / total) * 100, 0, 100) : 0;

  const xtrackVal = state.xtrackErrorM;
  const absXtrack = xtrackVal != undefined ? Math.abs(xtrackVal) : undefined;
  const xtrackRatio =
    xtrackVal != undefined ? clamp(xtrackVal / XTRACK_LIMIT_M, -1, 1) : 0;
  const xtrackColor =
    absXtrack == undefined
      ? "#8e8e98"
      : absXtrack <= 1.0
        ? "#4caf50"
        : absXtrack <= 3.0
          ? "#e5a00d"
          : "#d9534f";
  const xtrackSide =
    xtrackVal == undefined
      ? ""
      : Math.abs(xtrackVal) < 0.05
        ? "ON TRACK"
        : xtrackVal > 0
          ? "RIGHT"
          : "LEFT";

  const bearingDelta =
    state.targetBearingDeg != undefined && state.navBearingDeg != undefined
      ? wrapDeltaDeg(state.targetBearingDeg - state.navBearingDeg)
      : undefined;

  const xtrackBarLeftPct = xtrackRatio >= 0 ? 50 : 50 + xtrackRatio * 50;
  const xtrackBarWidthPct = Math.abs(xtrackRatio) * 50;

  return (
    <div
      style={{
        width: "100%",
        height: "100%",
        boxSizing: "border-box",
        backgroundColor: "#121217",
        color: "#e4e4e7",
        fontFamily: FONT_SANS,
        padding: 8,
        display: "flex",
        flexDirection: "column",
        gap: 6,
        overflow: "auto",
      }}
    >
      {/* Jitter-Free Header */}
      <div
        style={{
          flexShrink: 0,
          backgroundColor: "#1b1b22",
          border: "1px solid #2d2d36",
          borderRadius: 3,
          padding: "5px 8px",
          display: "flex",
          alignItems: "center",
          gap: 8,
          flexWrap: "nowrap",
          overflow: "hidden",
          minWidth: 0,
        }}
      >
        <span
          style={{
            flexShrink: 0,
            width: 72,
            display: "inline-flex",
            alignItems: "center",
            gap: 5,
            fontFamily: FONT_SANS,
            fontSize: 10.5,
            fontWeight: 600,
            letterSpacing: "0.04em",
            color: armedColor,
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          <span
            style={{
              width: 6,
              height: 6,
              borderRadius: "50%",
              backgroundColor: armedColor,
              flexShrink: 0,
            }}
          />
          {armedLabel}
        </span>

        <span style={{ width: 1, height: 12, backgroundColor: "#2d2d36", flexShrink: 0 }} />

        <span
          style={{
            flexShrink: 0,
            width: 76,
            fontFamily: FONT_MONO,
            fontVariantNumeric: "tabular-nums",
            fontSize: 11,
            fontWeight: 600,
            color: "#e4e4e7",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={modeLabel}
        >
          {modeLabel}
        </span>

        <span style={{ width: 1, height: 12, backgroundColor: "#2d2d36", flexShrink: 0 }} />

        <span
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: FONT_MONO,
            fontSize: 11,
            fontWeight: 600,
            color: "#a1a1aa",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={vehicleDisplay}
        >
          {vehicleDisplay}
        </span>

        <span style={{ width: 1, height: 12, backgroundColor: "#2d2d36", flexShrink: 0 }} />

        <span
          style={{
            flexShrink: 0,
            width: 54,
            textAlign: "right",
            fontFamily: FONT_SANS,
            fontSize: 10,
            fontWeight: 600,
            letterSpacing: "0.04em",
            color: state.parseError != undefined ? "#d9534f" : state.hasMissionData ? "#4caf50" : "#8e8e98",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
        >
          {state.parseError != undefined ? "ERR" : state.hasMissionData ? "ACTIVE" : "IDLE"}
        </span>
      </div>

      {/* Active Waypoint Progress */}
      <div
        style={{
          flexShrink: 0,
          backgroundColor: "#1b1b22",
          border: "1px solid #2d2d36",
          borderRadius: 3,
          padding: "7px 8px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "nowrap",
            minWidth: 0,
          }}
        >
          <span
            style={{
              fontFamily: FONT_SANS,
              fontSize: 10,
              fontWeight: 600,
              color: "#8e8e98",
              letterSpacing: "0.05em",
              whiteSpace: "nowrap",
            }}
          >
            ACTIVE WAYPOINT
          </span>
          <div
            style={{
              display: "flex",
              alignItems: "baseline",
              gap: 8,
              flexShrink: 0,
            }}
          >
            <span
              style={{
                fontFamily: FONT_MONO,
                fontVariantNumeric: "tabular-nums",
                fontSize: 15,
                fontWeight: 600,
                color: "#e4e4e7",
                whiteSpace: "nowrap",
              }}
            >
              {wpText}
            </span>
            {hasTotal && (
              <span
                style={{
                  fontFamily: FONT_MONO,
                  fontVariantNumeric: "tabular-nums",
                  fontSize: 11,
                  fontWeight: 500,
                  color: "#8e8e98",
                  width: 38,
                  textAlign: "right",
                  whiteSpace: "nowrap",
                }}
              >
                {`${Math.round(progressPct)}%`}
              </span>
            )}
          </div>
        </div>

        {hasTotal && (
          <div
            style={{
              height: 6,
              backgroundColor: "#121217",
              border: "1px solid #2d2d36",
              borderRadius: 2,
              overflow: "hidden",
            }}
          >
            <div
              style={{
                width: `${progressPct}%`,
                height: "100%",
                backgroundColor: "#4a9eff",
              }}
            />
          </div>
        )}
      </div>

      {/* Distance & Altitude/Depth Error */}
      <div
        style={{
          flexShrink: 0,
          display: "grid",
          gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
          gap: 6,
        }}
      >
        <MetricCell label="DISTANCE TO WP" value={formatNumber(state.wpDistM, 1)} unit="m" />
        <MetricCell label="ALT / DEPTH ERROR" value={formatSigned(state.altErrorM, 2)} unit="m" />
      </div>

      {/* Cross-Track Error Bipolar Bar (-5m .. +5m) */}
      <div
        style={{
          flexShrink: 0,
          backgroundColor: "#1b1b22",
          border: "1px solid #2d2d36",
          borderRadius: 3,
          padding: "7px 8px",
          display: "flex",
          flexDirection: "column",
          gap: 6,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "baseline",
            justifyContent: "space-between",
            gap: 8,
            flexWrap: "nowrap",
          }}
        >
          <span
            style={{
              fontFamily: FONT_SANS,
              fontSize: 10,
              fontWeight: 600,
              color: "#8e8e98",
              letterSpacing: "0.05em",
              whiteSpace: "nowrap",
            }}
          >
            CROSS-TRACK ERROR
          </span>
          <div style={{ display: "flex", alignItems: "baseline", gap: 6, flexShrink: 0 }}>
            {xtrackSide !== "" && (
              <span
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: 10,
                  fontWeight: 600,
                  color: xtrackColor,
                  letterSpacing: "0.04em",
                  whiteSpace: "nowrap",
                }}
              >
                {xtrackSide}
              </span>
            )}
            <span
              style={{
                fontFamily: FONT_MONO,
                fontVariantNumeric: "tabular-nums",
                fontSize: 13,
                fontWeight: 600,
                color: xtrackVal != undefined ? "#e4e4e7" : "#8e8e98",
                whiteSpace: "nowrap",
              }}
            >
              {formatSigned(xtrackVal, 2)}
              <span
                style={{
                  fontFamily: FONT_SANS,
                  fontSize: 10,
                  fontWeight: 400,
                  color: "#8e8e98",
                  marginLeft: 3,
                }}
              >
                m
              </span>
            </span>
          </div>
        </div>

        <div
          style={{
            position: "relative",
            height: 12,
            backgroundColor: "#121217",
            border: "1px solid #2d2d36",
            borderRadius: 2,
            overflow: "hidden",
          }}
        >
          {xtrackVal != undefined && xtrackBarWidthPct > 0 && (
            <div
              style={{
                position: "absolute",
                top: 0,
                bottom: 0,
                left: `${xtrackBarLeftPct}%`,
                width: `${xtrackBarWidthPct}%`,
                backgroundColor: xtrackColor,
              }}
            />
          )}
          <div
            style={{
              position: "absolute",
              top: 0,
              bottom: 0,
              left: "50%",
              width: 1,
              backgroundColor: "#52525e",
            }}
          />
        </div>

        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            fontFamily: FONT_MONO,
            fontVariantNumeric: "tabular-nums",
            fontSize: 10,
            color: "#8e8e98",
            lineHeight: "12px",
          }}
        >
          <span>{`-${XTRACK_LIMIT_M}m`}</span>
          <span>0m</span>
          <span>{`+${XTRACK_LIMIT_M}m`}</span>
        </div>
      </div>

      {/* Heading Guidance: Target Bearing vs Nav Bearing */}
      <div
        style={{
          flexShrink: 0,
          display: "grid",
          gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
          gap: 6,
        }}
      >
        <MetricCell
          label="TARGET BEARING"
          value={
            state.targetBearingDeg != undefined
              ? `${formatBearing(state.targetBearingDeg)}\u00B0`
              : "---"
          }
          unit="deg"
        />
        <MetricCell
          label="NAV BEARING"
          value={
            state.navBearingDeg != undefined ? `${formatBearing(state.navBearingDeg)}\u00B0` : "---"
          }
          unit="deg"
        />
        <MetricCell
          label="BEARING DELTA"
          value={bearingDelta != undefined ? `${formatSigned(bearingDelta, 1)}\u00B0` : "---"}
          unit="deg"
          valueColor={
            bearingDelta == undefined
              ? "#8e8e98"
              : Math.abs(bearingDelta) <= 5
                ? "#4caf50"
                : Math.abs(bearingDelta) <= 20
                  ? "#e5a00d"
                  : "#d9534f"
          }
        />
      </div>

      {/* Compact Topic / Error Footer */}
      <div
        style={{
          flexShrink: 0,
          marginTop: "auto",
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          gap: 8,
          flexWrap: "nowrap",
          minWidth: 0,
          padding: "2px 2px 0",
        }}
      >
        <span
          style={{
            flex: 1,
            minWidth: 0,
            fontFamily: FONT_MONO,
            fontSize: 10,
            color: state.parseError != undefined ? "#d9534f" : "#6b6b76",
            whiteSpace: "nowrap",
            overflow: "hidden",
            textOverflow: "ellipsis",
          }}
          title={state.parseError ?? resolvedTopics.mission}
        >
          {state.parseError ?? resolvedTopics.mission}
        </span>
      </div>
    </div>
  );
}

export function initMissionStatusPanel(context: PanelExtensionContext): () => void {
  const root = createRoot(context.panelElement);
  root.render(<MissionStatusPanel context={context} />);

  return () => {
    root.unmount();
  };
}
