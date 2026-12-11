/**
 * ResusSim Monitor - Landing, Join Session, and Session Hub page logic.
 */

(function () {
  "use strict";

  const App = window.ResusApp;
  const path = window.location.pathname.replace(/\/+$/, "") || "/";
  const isJoinRoute = path === "/join" || path === "/set_id";
  const justJoined = App.getUrlParam("joined") === "1";

  let sessionId = App.getSavedSessionId();
  App.initNavbar(sessionId);

  const flashBanner = document.getElementById("flashBanner");
  const getStartedSection = document.getElementById("getStartedSection");
  const joinSection = document.getElementById("joinSection");
  const hubSection = document.getElementById("hubSection");
  const btnBackHome = document.getElementById("btnBackHome");

  // Live animated mini-monitor preview in hero
  const previewEngine = new window.PatientWaveformEngine(
    {
      ecg: document.getElementById("previewEcg"),
      pleth: document.getElementById("previewPleth"),
      bp: document.getElementById("previewBp"),
      resp: document.getElementById("previewResp"),
      etco2: document.getElementById("previewEtco2"),
    },
    { sweepSeconds: 4.8 }
  );
  previewEngine.setVitals({
    rhythm: "r_sr",
    hr: 84,
    rr: 16,
    spo2: 99,
    sbp: 124,
    dbp: 78,
    etco2: 5.066,
  });
  previewEngine.start();

  function showFlash(msg) {
    if (!flashBanner) return;
    flashBanner.textContent = msg;
    flashBanner.hidden = false;
  }

  function renderView() {
    getStartedSection.hidden = true;
    joinSection.hidden = true;
    hubSection.hidden = true;

    if (isJoinRoute) {
      joinSection.hidden = false;
      if (sessionId && btnBackHome) {
        btnBackHome.href = App.buildPageHref("/", sessionId);
        btnBackHome.hidden = false;
      }
      const input = document.getElementById("sessionIdInput");
      if (input && sessionId) {
        input.placeholder = `Current: ${sessionId}`;
      }
      return;
    }

    if (sessionId) {
      hubSection.hidden = false;
      document.getElementById("hubControlLink").href = App.buildPageHref("/control", sessionId);
      document.getElementById("hubMonitorLink").href = App.buildPageHref("/monitor", sessionId);
      App.initNavbar(sessionId);
      App.initSessionPairingCard(document.getElementById("hubQrCard"), sessionId, "hub");
      if (justJoined) {
        showFlash(`Connected to session ${sessionId}. Choose whether this device is the Controller or Patient Monitor.`);
      }
    } else {
      getStartedSection.hidden = false;
    }
  }

  async function startNewSession() {
    try {
      const env = await App.createSession();
      sessionId = App.saveSessionId(env.session_id);
      const nextUrl = App.buildPageHref("/", sessionId);
      window.history.replaceState({}, "", nextUrl);
      showFlash(
        `New session ${sessionId} created! Scan the QR code or enter this ID on another device to connect.`
      );
      if (isJoinRoute) {
        window.location.href = nextUrl;
        return;
      }
      renderView();
    } catch (err) {
      alert(err.message || "Could not create session");
    }
  }

  const btnStartNew = document.getElementById("btnStartNew");
  if (btnStartNew) {
    btnStartNew.addEventListener("click", startNewSession);
  }

  const btnShowJoin = document.getElementById("btnShowJoin");
  if (btnShowJoin) {
    btnShowJoin.addEventListener("click", () => {
      window.location.href = "/join";
    });
  }

  const btnGenerateRandom = document.getElementById("btnGenerateRandom");
  if (btnGenerateRandom) {
    btnGenerateRandom.addEventListener("click", startNewSession);
  }

  const joinForm = document.getElementById("joinForm");
  if (joinForm) {
    joinForm.addEventListener("submit", async (e) => {
      e.preventDefault();
      const input = document.getElementById("sessionIdInput");
      const errBox = document.getElementById("joinError");
      const raw = (input.value || "").trim().toUpperCase();
      errBox.hidden = true;

      if (!/^[A-Z0-9_-]{3,24}$/.test(raw)) {
        errBox.textContent = "Session ID must be 3–24 characters using letters, numbers, '-' or '_'.";
        errBox.hidden = false;
        return;
      }

      try {
        const env = await App.fetchSession(raw, true);
        sessionId = App.saveSessionId(env.session_id);
        window.location.href = App.buildPageHref("/", sessionId) + "&joined=1";
      } catch (err) {
        errBox.textContent = err.message || "Could not connect to session";
        errBox.hidden = false;
      }
    });
  }

  // Verify existing session exists on server when landing on hub
  if (!isJoinRoute && sessionId) {
    App.fetchSession(sessionId, true).catch(() => {});
  }

  renderView();
})();
