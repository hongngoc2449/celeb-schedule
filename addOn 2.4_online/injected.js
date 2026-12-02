// injected.js - addOn 2.1_online (Blob URL + CSP Nonce bypass)
(function () {
  if (window.dhnExecHandler) {
    window.removeEventListener("EXEC_JS", window.dhnExecHandler);
    console.log("Injected: Removed existing EXEC_JS listener");
  }

  function getCspNonce() {
    try {
      const el = document.querySelector("script[nonce]");
      return el ? (el.nonce || el.getAttribute("nonce") || "") : "";
    } catch (_) {
      return "";
    }
  }

  window.dhnExecHandler = async function (e) {
    try {
      const userCode = e.detail;
      console.log("Injected: Executing user code:", userCode ? (userCode.substring(0, 100) + "...") : "");

      const channelId = "dhn_exec_" + Date.now() + "_" + Math.random().toString(36).substr(2, 9);
      const existingNonce = getCspNonce();

      const wrappedCode = `
        (async function() {
          try {
            const evalResult = await Promise.resolve().then(() => {
              return (${userCode});
            })();
            window['${channelId}'] = { done: true, success: true, result: (evalResult === undefined || evalResult === null) ? "__null__" : evalResult };
          } catch (error) {
            window['${channelId}'] = { done: true, success: false, result: "Error: " + (error ? (error.message || error.toString()) : "Unknown error") };
          }
        })();
      `;

      let script = document.createElement("script");
      let blobUrl = null;

      try {
        const blob = new Blob([wrappedCode], { type: "application/javascript" });
        blobUrl = URL.createObjectURL(blob);
        script.src = blobUrl;
      } catch (err) {
        script.textContent = wrappedCode;
      }

      if (existingNonce) {
        script.setAttribute("nonce", existingNonce);
        script.nonce = existingNonce;
      }

      script.onload = () => {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        script.remove();
      };

      script.onerror = (err) => {
        if (blobUrl) URL.revokeObjectURL(blobUrl);
        script.remove();
        console.warn("Injected: Blob script failed, trying fallback inline with nonce...", err);
        try {
          const fallbackScript = document.createElement("script");
          if (existingNonce) {
            fallbackScript.setAttribute("nonce", existingNonce);
            fallbackScript.nonce = existingNonce;
          }
          fallbackScript.textContent = wrappedCode;
          (document.head || document.documentElement).appendChild(fallbackScript);
          setTimeout(() => fallbackScript.remove(), 1000);
        } catch (fbErr) {
          console.error("Injected: Fallback script failed:", fbErr);
        }
      };

      (document.head || document.documentElement).appendChild(script);

      const res = await new Promise((resolve) => {
        const checkInterval = setInterval(() => {
          if (window[channelId] && window[channelId].done) {
            clearInterval(checkInterval);
            const data = window[channelId];
            delete window[channelId];
            resolve(data.result);
          }
        }, 15);

        setTimeout(() => {
          clearInterval(checkInterval);
          if (window[channelId]) delete window[channelId];
          resolve("Script execution timeout");
        }, 12000);
      });

      console.log("Injected: Execution result:", typeof res === "string" ? res.substring(0, 100) : res);
      window.postMessage({ type: "INJECT_RESULT", channelId, result: res === undefined ? "__null__" : res }, "*");
    } catch (err) {
      console.error("Injected: Execution error:", err);
      window.postMessage({ type: "INJECT_RESULT", result: "Error: " + err.toString() }, "*");
    }
  };

  window.addEventListener("EXEC_JS", window.dhnExecHandler);
  console.log("Injected: Added new EXEC_JS listener");
})();
