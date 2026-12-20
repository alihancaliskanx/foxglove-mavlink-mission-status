# MAVLink Mission Status

A Foxglove Studio extension panel for active waypoint progress, distance to target, cross-track error, and heading guidance telemetry.

## Topics

The panel subscribes to:

- **`<prefix>/mav/mission`** (`std_msgs/msg/String`): JSON payload containing mission navigation fields:

```json
{
  "seq": 3,
  "total": 10,
  "wp_dist_m": 42.5,
  "xtrack_error_m": -0.85,
  "target_bearing_deg": 124.0,
  "nav_bearing_deg": 121.5,
  "alt_error_m": 0.12
}
```

- **`/diagnostics`** (`diagnostic_msgs/msg/DiagnosticArray`): Vehicle `armed` and `mode` summary from matching diagnostic status entries.

When **Topic prefix** is left empty, the panel auto-detects the prefix from the first available `*/mav/mission` topic, falling back to `*/odometry`.

## Panel Features

- **Vehicle Header**: Armed state, flight/vehicle mode, vehicle identifier, and mission data status.
- **Active Waypoint**: Current waypoint (`WP # / total`) with progress bar when `total > 0`.
- **Cross-Track Error**: Signed deviation in meters with a centered bipolar bar (`-5m` to `+5m`).
- **Guidance Readouts**: Distance to waypoint (`m`), altitude/depth error (`m`), target bearing (`deg`), navigation bearing (`deg`), and bearing delta (`deg`).

## Panel Settings

| Setting | Description | Default |
| --- | --- | --- |
| **Topic prefix** | Vehicle namespace prefix (e.g. `/usv`) | Auto-detect from `*/mav/mission` or `*/odometry` |
| **Mission topic** | Override for `std_msgs/msg/String` mission JSON topic | `<prefix>/mav/mission` |
| **Diagnostics topic** | Override for `diagnostic_msgs/msg/DiagnosticArray` topic | `/diagnostics` |

## Installation

### From a `.foxe` package

Drag and drop the generated `.foxe` file into Foxglove Studio, or install it through **Extensions -> Install local extension**.

### From source

```sh
npm install
npm run build
npm run package
```

To install directly into a local Foxglove desktop installation:

```sh
npm run local-install
```
