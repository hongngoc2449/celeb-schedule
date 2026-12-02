// Content script - addOn 2.1_online
chrome.runtime.onMessage.addListener(function (request, sender, sendResponse) {
  if (request.msg === "runJS") {
    if (request.href && document.location.href.indexOf(request.href) === -1) {
      sendResponse({ result: "URL does not match current page" });
      return true;
    }

    let responseSent = false;
    const messageListener = (event) => {
      if (event.data && event.data.type === "INJECT_RESULT" && !responseSent) {
        responseSent = true;
        window.removeEventListener("message", messageListener);
        let resVal = event.data.result;
        if (resVal === "__null__") resVal = null;
        console.log("ContentScript: Sending response:", resVal);
        sendResponse({ result: resVal });
      }
    };
    window.addEventListener("message", messageListener);

    const fallbackTimer = setTimeout(() => {
      if (!responseSent) {
        responseSent = true;
        window.removeEventListener("message", messageListener);
        console.warn("ContentScript: No INJECT_RESULT received, sending timeout response");
        sendResponse({ result: "Script execution timeout" });
      }
    }, 15000);

    // Chờ injected.js nạp hoàn tất rồi mới dispatch EXEC_JS
    ensureInjectedAndExecute(request.code, () => {
      // Done triggering
    });

    return true;
  }
});

function ensureInjectedAndExecute(userCode, callback) {
  const isInjected = document.querySelector('script[data-dhn-injected="true"]');
  
  function fireEvent() {
    window.dispatchEvent(new CustomEvent("EXEC_JS", { detail: userCode }));
    if (callback) callback();
  }

  if (isInjected) {
    fireEvent();
    return;
  }

  console.log("ContentScript: Injecting injected.js...");
  const script = document.createElement("script");
  script.src = chrome.runtime.getURL("injected.js");
  script.setAttribute("data-dhn-injected", "true");

  try {
    const nonceEl = document.querySelector("script[nonce]");
    const nonce = nonceEl ? (nonceEl.nonce || nonceEl.getAttribute("nonce") || "") : "";
    if (nonce) {
      script.setAttribute("nonce", nonce);
      script.nonce = nonce;
    }
  } catch (_) {}

  script.onload = () => {
    console.log("ContentScript: injected.js loaded successfully, firing EXEC_JS");
    fireEvent();
  };
  script.onerror = (err) => {
    console.error("ContentScript: Failed to load injected.js:", err);
    script.remove();
  };

  (document.head || document.documentElement).appendChild(script);
  console.log("ContentScript: Script tag added to DOM");
}
