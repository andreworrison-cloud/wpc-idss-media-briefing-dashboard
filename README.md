# WPC IDSS and Media Briefing Dashboard

[Open the map](https://andreworrison-cloud.github.io/wpc-idss-media-briefing-dashboard/) · [Prepare a media brief](https://andreworrison-cloud.github.io/wpc-idss-media-briefing-dashboard/#brief) · [Inspect source status](https://andreworrison-cloud.github.io/wpc-idss-media-briefing-dashboard/#sources)

The Overview opens on dated radar reflectivity alongside a state outage map, 15-minute national outage history, FAA airport notices, river stages, and the selected hazard’s resident estimate. The field report board counts closures, stranded vehicles, rescues and structural damage in preliminary NWS reports and shows the location and time of recent reports. Three plotted WPC previews open Day 1 excessive rainfall, Day 1 winter impacts, and active MPDs on the main map. Select a forecast, measured report, or infrastructure product in the map controls. The observation index filters by hazard, state, issuing office or place, source and observation window. The observation-time chart compares LSR and PNS counts. Select an interval to narrow the list. Selected resident footprints can be carried into a state-scoped, printable media brief with numbered evidence links. All times are UTC.

| View | Source and interpretation |
| --- | --- |
| Radar | The current, commit-pinned MRMS lowest-altitude reflectivity mosaic and its recent frames from the public Hydro Dashboard. If MRMS is late, IDSS checks a separately dated IEM NEXRAD base reflectivity image. The legend and source change with the product. An open viewer can verify a newer frame directly if a scheduled snapshot ages out. Coverage is CONUS. |
| WPC MPDs | Bulletin polygons, affected area, concerning line and validity period. The WPC active list and recent NWS distribution distinguish a quiet period from a source outage. |
| Winter weather | NWS watches, warnings and advisories use their official storm polygons or named forecast zones. WPC WSSI has Day 1, 2, 3 and combined periods. Snow and ice probabilities have separate thresholds and valid times. NOHRSC supplies the dated snow depth and snow-water-equivalent analyses. IDSS reads the public NOAA sources used by the Winter Weather Dashboard. |
| LSRs and Public Information Statements | On the [Reports map](https://andreworrison-cloud.github.io/wpc-idss-media-briefing-dashboard/#reports-map), **×4** means four entries grouped at the current zoom. **Label individual amounts** adds unit-bearing readings to single reports. Select a group for the LSR/PNS breakdown, recent amounts by measurement type and individual reports with their UTC times, qualifiers and bulletin links. The Observations tab also includes locations given only in text. Each PNS observation counts separately, and both sources can carry the same reading. |
| Air travel | Overview and the [aviation view](https://andreworrison-cloud.github.io/wpc-idss-media-briefing-dashboard/#aviation) show FlightAware’s publisher-provided airport delay map and radar. Open MiseryMap for FlightAware’s airport delay and cancellation breakdown, or select today’s U.S. totals. FAA NAS Status supplies notices and delay lengths. BTS provides separately dated monthly domestic carrier statistics. |
| Power | Customer accounts without power across participating utilities. The state and county heatmaps use the timestamps for their own geographic level. Automatic mode shows states nationally and counties at a closer zoom. Missing reports, zeroes and unavailable coverage have separate labels. [Data from Power Out Map](https://poweroutmap.com/) |
| People in hazard areas | 2020 U.S. Census block-group population centers assigned once to the highest overlapping category per product, with state breakdowns. WPC’s published Day 1 estimate has its own vintage and methodology. Grouped NWS winter issuances use the verified public forecast zones or original storm polygons. Active WPC discussion footprints and all five native combined WSSI categories also have estimates when qualified. Exposure can exceed the number of people experiencing the hazard. |
| Ground impacts | Choose River gauges for NOAA NWPS observations at minor, moderate or major flood stage, or Impact reports for preliminary NWS reports of disruptions from the IEM archive. Mixed groups break out the number from each source. |

The map uses [weather.gov alert colors and priorities](https://www.weather.gov/help-map), WPC’s ERO, WSSI and extended-outlook colors, and NOAA’s observed river-stage colors. County boundaries come from the Census cartographic boundary files. The county heatmap can use the historical Connecticut geographies when a utility report supplies those identifiers.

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
