(function () {
  "use strict";

  // 10,000 steps at 0.762 m per step.
  var STEP_METERS = 0.762;
  var TARGET_METERS = Math.round(10000 * STEP_METERS); // 7620
  var SEEDS_PER_PLAN = 3;
  // api.openrouteservice.org shut down 2026-11-24; the API moved here.
  var ORS_URL = "https://api.heigit.org/openrouteservice/v2/directions/foot-walking/geojson";
  var KEY_STORAGE = "ors-api-key";

  var map = L.map("map").setView([40.7608, -111.891], 13);
  // Esri's street tiles work from a file:// page; openstreetmap.org's own
  // servers refuse requests without a referer, and Carto now wants a key.
  L.tileLayer(
    "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
    {
      maxZoom: 19,
      attribution:
        "Tiles &copy; Esri &mdash; Sources: Esri, HERE, Garmin, OpenStreetMap contributors",
    }
  ).addTo(map);

  var startMarker = null;
  var trailLine = null;
  var nextSeed = 0;
  var planning = false;

  var keyInput = document.getElementById("api-key");
  var locateBtn = document.getElementById("locate-btn");
  var planBtn = document.getElementById("plan-btn");
  var anotherBtn = document.getElementById("another-btn");
  var statusEl = document.getElementById("status");
  var statsEl = document.getElementById("stats");
  var statDistance = document.getElementById("stat-distance");
  var statSteps = document.getElementById("stat-steps");
  var statTime = document.getElementById("stat-time");

  // --- API key, remembered in this browser only ---
  try {
    keyInput.value = localStorage.getItem(KEY_STORAGE) || "";
  } catch (e) {
    /* storage unavailable; the key just has to be re-entered */
  }
  keyInput.addEventListener("change", function () {
    try {
      localStorage.setItem(KEY_STORAGE, keyInput.value.trim());
    } catch (e) {
      /* ignore */
    }
  });

  function setStatus(message, isError) {
    statusEl.textContent = message;
    statusEl.classList.toggle("error", Boolean(isError));
  }

  function setStart(latlng, label) {
    if (startMarker) {
      startMarker.setLatLng(latlng);
    } else {
      startMarker = L.marker(latlng).addTo(map);
    }
    startMarker.bindPopup("Walk start").openPopup();
    planBtn.disabled = false;
    setStatus(label + " Press \u201CPlan walk\u201D to draw a ~10,000-step loop.");
  }

  // --- Start point: map click (no permission prompt) ---
  map.on("click", function (e) {
    if (planning) return;
    setStart(e.latlng, "Start set.");
  });

  // --- Start point: location, requested only from this control ---
  locateBtn.addEventListener("click", function () {
    if (!navigator.geolocation) {
      setStatus("This browser has no location support. Click the map instead.", true);
      return;
    }
    locateBtn.disabled = true;
    setStatus("Asking for your location\u2026");
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        locateBtn.disabled = false;
        var latlng = L.latLng(pos.coords.latitude, pos.coords.longitude);
        map.setView(latlng, 15);
        setStart(latlng, "Start set to your location.");
      },
      function (err) {
        locateBtn.disabled = false;
        var why =
          err.code === err.PERMISSION_DENIED
            ? "Location was blocked. Browsers only share it on https or localhost, so a page opened from disk cannot use it."
            : "Location lookup failed.";
        setStatus(why + " Click the map to set the start.", true);
      },
      { timeout: 10000 }
    );
  });

  // --- Routing ---
  function requestLoop(key, start, seed) {
    return fetch(ORS_URL, {
      method: "POST",
      headers: {
        Authorization: key,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        coordinates: [[start.lng, start.lat]],
        instructions: false,
        options: {
          round_trip: { length: TARGET_METERS, points: 5, seed: seed },
        },
      }),
    }).then(function (res) {
      if (!res.ok) {
        return res
          .json()
          .catch(function () {
            return {};
          })
          .then(function (body) {
            var detail = body && body.error && (body.error.message || body.error);
            throw new Error(
              "Routing failed (" + res.status + ")" + (detail ? ": " + detail : "")
            );
          });
      }
      return res.json();
    });
  }

  function planWalk() {
    var key = keyInput.value.trim();
    if (!key) {
      setStatus("Paste an OpenRouteService API key above first.", true);
      keyInput.focus();
      return;
    }
    if (!startMarker) {
      setStatus("Click the map to set a starting point first.", true);
      return;
    }

    planning = true;
    planBtn.disabled = true;
    anotherBtn.disabled = true;
    setStatus("Planning your walk\u2026");

    var start = startMarker.getLatLng();
    var seeds = [];
    for (var i = 0; i < SEEDS_PER_PLAN; i++) {
      seeds.push(nextSeed + i);
    }
    nextSeed += SEEDS_PER_PLAN;

    Promise.all(
      seeds.map(function (seed) {
        return requestLoop(key, start, seed).then(
          function (geojson) {
            return geojson;
          },
          function (err) {
            return { failed: err };
          }
        );
      })
    )
      .then(function (results) {
        var best = null;
        var bestDiff = Infinity;
        var firstError = null;

        results.forEach(function (result) {
          if (result.failed) {
            if (!firstError) firstError = result.failed;
            return;
          }
          var feature = result.features && result.features[0];
          var summary = feature && feature.properties && feature.properties.summary;
          if (!feature || !summary) return;
          var diff = Math.abs(summary.distance - TARGET_METERS);
          if (diff < bestDiff) {
            bestDiff = diff;
            best = feature;
          }
        });

        if (!best) {
          throw firstError || new Error("No route came back for this spot.");
        }
        showTrail(best);
      })
      .catch(function (err) {
        setStatus(err.message + " Try another spot or check the key.", true);
      })
      .finally(function () {
        planning = false;
        planBtn.disabled = false;
        anotherBtn.disabled = !trailLine;
      });
  }

  function showTrail(feature) {
    if (trailLine) {
      map.removeLayer(trailLine);
    }
    trailLine = L.geoJSON(feature, {
      style: { color: "#d63a3a", weight: 4, opacity: 0.85 },
    }).addTo(map);
    map.fitBounds(trailLine.getBounds(), { padding: [30, 30] });

    var summary = feature.properties.summary;
    var km = summary.distance / 1000;
    var steps = Math.round(summary.distance / STEP_METERS);
    var minutes = Math.round(summary.duration / 60);
    var timeText =
      minutes >= 60
        ? Math.floor(minutes / 60) + " h " + (minutes % 60) + " min"
        : minutes + " min";

    statDistance.textContent = km.toFixed(1) + " km";
    statSteps.textContent = steps.toLocaleString();
    statTime.textContent = timeText;
    statsEl.hidden = false;

    setStatus("Here is your walk. \u201CAnother route\u201D keeps the start and rolls a new loop.");
  }

  planBtn.addEventListener("click", planWalk);
  anotherBtn.addEventListener("click", planWalk);
})();
