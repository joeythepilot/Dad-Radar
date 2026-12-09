const fs = require("fs");
const path = require("path");
const express = require("express");

require("dotenv").config({ quiet: true });

const {
  getUpcomingEvents,
  isCalendarAuthorizationError
} = require("./calendar-service");

const {
  getLiveFlightSnapshot
} = require("./live-flight-provider-service");
const {
  getOperationalStatus
} = require("./flightaware-operational-service");
const {
  addDiagnostic,
  recentDiagnostics
} = require("./diagnostic-log");
const {
  getRadarImage
} = require("./weather-radar-service");
const {
  createServerInstanceId,
  readDeploymentVersion
} = require("./deployment-version");

const {createAirportSurfaceService} = require("./airport-surface-service");
const airportSurface = createAirportSurfaceService({report: addDiagnostic});
const privateHomePosition = require('./private-home-position')
  .readPrivateHomePosition(process.env.DADRADAR_HOME_POSITION_FILE || undefined);
const masterState = require("./master-state-service").createMasterStateService({
  homePosition: privateHomePosition,
  getCalendar: getUpcomingEvents,
  getFlight: getLiveFlightSnapshot,
  getOperational: getOperationalStatus,
  report: addDiagnostic
});

const app = express();
const port = Number(process.env.PORT) || 4173;
const host =
  process.env.HOST || "0.0.0.0";
const projectRoot = path.join(
  __dirname,
  ".."
);
const deploymentVersion =
  readDeploymentVersion();
const serverInstanceId =
  createServerInstanceId();
app.locals.displayRevision = Object.freeze({version: deploymentVersion, instanceId: serverInstanceId});
let shutterTestToken = null;
let stationIdentTest = null;

function stampDisplayHtml(html) {
  return html.replace("</head>",
    `<meta name="dad-radar-instance" content="${serverInstanceId}">\n` +
    `<meta name="dad-radar-version" content="${deploymentVersion || ""}">\n</head>`);
}

const displayHtml = stampDisplayHtml(fs
  .readFileSync(
    path.join(projectRoot, "index.html"),
    "utf8"
  )
  .replace(
    "</head>",
    [
      "  <link",
      "    rel=\"stylesheet\"",
      "    href=\"./assets/ui/airport-placard-enamel-v10.css?v=10.0\"",
      "  >",
      "</head>"
    ].join("\n")
  ));

const PUBLIC_DIRECTORIES = [
  "Mobile",
  "App",
  "UI",
  "assets",
  "config",
  "data",
  "models",
  "services"
];

app.use("/api", (_request, response, next) => {
  response.set("Cache-Control", "private, no-store");
  next();
});
app.get("/Mobile/sw.js", (_request, response) => {
  response.set({"Service-Worker-Allowed": "/mobile", "Cache-Control": "no-cache"});
  response.sendFile(path.join(projectRoot, "Mobile", "sw.js"));
});

app.use(
  express.json({ limit: "16kb" })
);

app.get("/api/airports/:code/surface", async (request, response) => {
  const result = await airportSurface.get(request.params.code);
  if (!result) return response.status(404).json({ok: false, error: "Unknown airport"});
  response.json(result);
});

app.get("/api/health", (request, response) => {
  response.json({
    ok: true,
    service: "Dad Radar",
    version: deploymentVersion,
    instanceId: serverInstanceId,
    flightData: {
      primaryProvider: "adsb.lol",
      providers: {
        "adsb.lol": { configured: true },
        flightradar24: {
          configured: Boolean(process.env.FR24_API_TOKEN)
        }
      },
      operationalStatus: {
        provider: "flightaware",
        configured: Boolean(process.env.FLIGHTAWARE_AEROAPI_KEY)
      },
      filedRoute: {
        provider: "flightaware",
        configured: Boolean(process.env.FLIGHTAWARE_AEROAPI_KEY)
      },
      weatherRadar: {
        provider: "NOAA NWS",
        configured: true
      }
    }
  });
});

// Display reads never trigger upstream requests.
app.get("/api/state", (_request, response) => {
  const state = masterState.read();
  let payload = state;

  const stationIdentToken = stationIdentTest && Date.now() - stationIdentTest.at < 45000
    ? stationIdentTest.token : null;
  if ((shutterTestToken || stationIdentToken) && state.resolved?.state) {
    payload = {
      ...state,
      revision: `${state.revision}|shutter:${shutterTestToken || ""}|ident:${stationIdentToken || ""}`,
      resolved: {
        ...state.resolved,
        state: {
          ...state.resolved.state,
          diagnostics: {
            ...(state.resolved.state.diagnostics || {}),
            shutterTestToken,
            stationIdentTestToken: stationIdentToken
          }
        }
      }
    };
  }

  response.status(state.ok ? 200 : 503).json(payload);
});
app.get("/api/calendar/upcoming", (_request, response) => {
  const calendar = masterState.readCalendar();
  response.status(calendar ? 200 : 503).json(calendar ? {ok: true, ...calendar} : {ok: false, error: "Schedule not ready."});
});
app.post("/api/flights/lookup", (_request, response) => {
  response.status(410).json({ok: false, error: "Refresh Dad Radar to use the shared home-server state."});
});

app.get("/api/diagnostics/recent", (request, response) => {
  response.json({
    ok: true,
    entries: recentDiagnostics(request.query.limit)
  });
});

app.post("/api/diagnostics/shutters-test", (_request, response) => {
  shutterTestToken = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  addDiagnostic("map-shutter-test", {token: shutterTestToken});
  response.json({ok: true, token: shutterTestToken});
});

app.post("/api/diagnostics/station-ident-test", (request, response) => {
  if (!["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress)) {
    response.status(403).json({ok: false, error: "Local diagnostic only."});
    return;
  }
  const token = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  stationIdentTest = {token, at: Date.now()};
  addDiagnostic("station-ident-request", {token});
  response.json({ok: true, token});
});

app.post("/api/diagnostics/event", (request, response) => {
  const allowed = new Set([
    "altitude-chime-crossing",
    "altitude-chime-test",
    "station-ident-test"
  ]);
  const type = String(request.body?.type ?? "");
  if (!allowed.has(type)) {
    response.status(400).json({ ok: false, error: "Unsupported diagnostic event." });
    return;
  }
  addDiagnostic(type, request.body);
  response.json({ ok: true });
});

app.get("/api/weather/radar", async (request, response) => {
  try {
    const radar = await getRadarImage(request.query);
    response.set({
      "Content-Type": radar.contentType,
      "Cache-Control": "public, max-age=300",
      "X-Dad-Radar-Cache": radar.cached ? "HIT" : "MISS"
    });
    response.send(radar.buffer);
  } catch (error) {
    addDiagnostic("weather-error", { message: error.message });
    response.status(error instanceof TypeError ? 400 : 204).end();
  }
});

// Reuse the primary display inside the family app scope and authentication boundary.
app.get(["/mobile", "/mobile/", "/mobile/full", "/mobile/full/"], (_request, response) => {
  const familyHtml = displayHtml
    .replace('<html lang="en">', '<html lang="en" data-family-full data-family-loading>')
    .replace('<head>', `<head><base href="/">
<style>
html[data-family-loading] .display-viewer{visibility:hidden!important;opacity:0!important;pointer-events:none!important}
#family-loading-cover{position:fixed;inset:0;z-index:2147483647;background:#111616;color:#efdfbf;display:flex;flex-direction:column;align-items:center;justify-content:center;padding:2rem;text-align:center;font:17px/1.6 Georgia,serif}
#family-loading-cover[hidden]{display:none}
#family-loading-cover h1{font-size:1.3rem;letter-spacing:.18em}
#family-loading-retry{font:inherit;color:inherit;border:1px solid #a78b52;background:transparent;padding:.5rem 1.3rem}
</style>
<script src="/Mobile/readiness.js?v=1"></script>
<script src="/Mobile/family-auth.js?v=1"></script>\n<script src="/Mobile/layout.js?v=7-wood-frames"></script>\n<link rel="manifest" href="/Mobile/manifest.webmanifest">\n<link rel="apple-touch-icon" href="/Mobile/icon.png">\n<meta name="apple-mobile-web-app-title" content="Dad Radar">\n<meta name="robots" content="noindex,nofollow">`)
    .replace('</head>', '<link rel="stylesheet" href="/Mobile/layout.css?v=7-wood-frames"></head>')
    .replace('<body>', '<body><section id="family-loading-cover" role="status" aria-live="polite"><h1>HOMING BEACON</h1><p id="family-loading-status">Preparing your family’s display…</p><button id="family-loading-retry" type="button" hidden>Try again</button><noscript>JavaScript is required to open the display.</noscript></section>');
  response.set("Cache-Control", "private, no-store").type("html").send(familyHtml);
});

for (const directory of
  PUBLIC_DIRECTORIES) {
  app.use(
    `/${directory}`,
    express.static(
      path.join(
        projectRoot,
        directory
      ),
      {
        dotfiles: "deny",
        fallthrough: false,
        index: false
      }
    )
  );
}

app.get("/", (_request, response) => {
  response.set("Cache-Control", "private, no-store").type("html").send(displayHtml);
});

app.get(
  ["/index.html", "/display"],
  (_request, response) => {
    response.set("Cache-Control", "private, no-store").type("html").send(displayHtml);
  }
);

function startServer(options = {}) {
  const listenPort =
    options.port ?? port;

  const listenHost =
    options.host ?? host;

  const server = app.listen(
    listenPort,
    listenHost,
    () => {
      const address =
        server.address();

      const displayedPort =
        address &&
        typeof address === "object"
          ? address.port
          : listenPort;

      console.log(
        `Dad Radar service running on port ${displayedPort}.`
      );
      console.log(
        `This PC: http://127.0.0.1:${displayedPort}`
      );
      console.log(
        "Family display: run npm.cmd run beta:address for the iPad address."
      );
    }
  );

  // The Windows background host imports startServer instead of running this file.
  // Keep both listeners in the shared startup and shutdown lifecycle.
  server.once("listening", () => {
    if (options.master !== false) masterState.start();
    server.once("close", () => masterState.stop());
    const gateway = require("./mobile-access").startMobileGateway(app, options.mobileOptions);
    server.mobileGateway = gateway;
    if (gateway) server.once("close", () => gateway.close());
  });

  server.on("error", (error) => {
    if (error.code === "EADDRINUSE") {
      console.error(
        `Dad Radar is already running on port ${listenPort}.`
      );
      console.error(
        `Open http://127.0.0.1:${listenPort} or stop the existing service before starting another copy.`
      );
      return;
    }

    console.error(
      "Dad Radar could not start:",
      error
    );
  });

  return server;
}

if (require.main === module) {
  startServer();
}

module.exports = {
  app,
  startServer,
  PUBLIC_DIRECTORIES,
  masterState
};
