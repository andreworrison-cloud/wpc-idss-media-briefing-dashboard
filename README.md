# WPC IDSS and Media Briefing Dashboard

[Open the dashboard](https://andreworrison-cloud.github.io/wpc-idss-media-briefing-dashboard/)

**Unified dashboard standard — December 27, 2026.** Operations, Media briefing and Regional IDSS share geographic scope, forecast day, theme and source validity. The 13 map tabs appear in this order: NWS Alerts, Radar, MPDs, EROs (Days 1–5), Winter, Heat, Days 3–7, LSRs, PNS, River, Power, Aviation and Roads. The national KPIs summarize forecast population exposure separately from reported societal impacts. The regional matrix has 10 FEMA regions and 12 hazard/impact columns, including HeatRisk, severe weather, power and roads. All times are UTC.

- **Alerts:** a browser retrieves the national NWS active alert inventory independently every two minutes while open, reconciles active Flash Flood Warning VTEC events, and matches native storm polygons or exact official typed UGC zones. An age-limited collector fallback is explicitly degraded. Missing or partial geography and expired data remain visible as such; never interpret unavailable as no alerts.
- **Forecasts:** WPC MPDs include valid times, tags and source links; all five EROs include the latest official discussion link. Days 4–5 use independent qualified WPC recovery before Census exposure is calculated. Winter includes verified alert and WSSI layers; HeatRisk has deterministic categorical and probabilistic grids with their separate valid dates.
- **Heat and transportation:** the existing ten-minute publication includes sanitized public transportation evidence and WPC HeatRisk files in a SHA-256 verified sidecar. No account-required DOT feeds or Compass feeds are collected. Availability varies by region; corridor and work-zone reports do not imply statewide closure coverage.
- **Impacts:** national/state/county electricity interruption records retain provider timestamps and report customer accounts, not people or weather attribution. FAA notices and links to FlightAware are not licensed flight cancellation counts. LSR and PNS observations retain their source, units, observation time and report evidence; grouped marker counts are not magnitudes. River gauges report observed flood categories, not forecast severity.
- **Population:** matched 2020 Census resident estimates represent forecast or alert area exposure, not actual injuries or disruptions. No combined risk score or resource allocation recommendation is implied.
- **Briefing workflow:** click or hover on geographic features, select a region or matrix cell for detail, change map extent with wheel/drag or reset, and use Present or Export visuals for media-ready views. Matthew Johnson’s Camera Monitor is linked as an external NOAA-access resource. Official warning decisions should always use official NWS products.

## Automated publication

cron-job.org runs two IDSS jobs every ten minutes, around the clock.

| Minutes past each UTC hour | Job |
| --- | --- |
| 00, 10, 20, 30, 40, 50 | Check the live weather, aviation and power feeds through the public collector’s `/api/refresh` endpoint. |
| 03, 13, 23, 33, 43, 53 | Update the reviewed IDSS data, including radar references, MPDs, winter products, geolocated LSR and PNS observations, river impacts and Census exposure estimates. |

The publication job sends an authenticated POST to `https://api.github.com/repos/andreworrison-cloud/wpc-idss-media-briefing-dashboard/actions/workflows/publish.yml/dispatches` with the JSON body `{"ref":"main"}`. Its fine-grained GitHub credential has Actions write access to this repository. Each update verifies the live homepage, data reader and SHA-256 hashes of both public documents. Open tabs check the small publication manifest every two minutes and download changed documents. Every panel retains its own source time and freshness status.

Main-branch pushes publish the viewer with a backup snapshot and exercise the desktop and phone layouts in Chrome. After verification, cleanup keeps the newest two IDSS deployment packages and two versions per winter cache, plus files used in the last 30 minutes. Cleanup starts deletions only during its first 90 seconds so large backlogs can carry over to the next release or expire normally. Select the browser checks option to redeploy and check the viewer during a manual dispatch.

The IDSS workflow accesses published Hydro assets and NOAA endpoints read-only. The upstream public collector provides NWS alerts, preliminary local storm reports, WPC rainfall, winter and medium-range hazards, Key Messages and archived shift handoffs. IDSS retrieves the WSSI polygons directly from NOAA, checks their edition and full ID inventory, and calculates resident counts before simplifying the map. Private staging, credentials and raw reports are excluded from this repository. The dedicated `idss-public-current` branch holds one reviewed board, shift edition and checksum manifest. A guarded update replaces only its generated files.

## Run locally

With Python 3.12, install `scripts/exposure-requirements.txt`, then run `PYTHONPATH=scripts python -m unittest discover -s tests`, `node --test tests/*.test.mjs`, and `python scripts/publish.py`. Serve the verified release with `python -m http.server 8000 --directory _site`.


A viewer deployment may use the last checksum-verified public board and handoff if the collector is unavailable. This never advances data timestamps or updates the public data pointer; data-only scheduled updates still require a recent collector revision.
