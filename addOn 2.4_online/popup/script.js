function getProfile() {
  console.log("Getting profile from storage...");
  chrome.storage.sync.get("profile", function (data) {
    console.log("Storage data received:", data);
    let profileName = "social-post"; // default value
    if (data && data.profile) {
      profileName = data.profile;
      console.log("Using existing profile:", profileName);
    } else {
      // Nếu không có profile, set default và lưu
      console.log("No profile found, setting default:", profileName);
      chrome.storage.sync.set({ profile: profileName });
    }
    document.getElementById("currentProfile").innerText = "Current profile: " + profileName;
  });
}

function setProfileName(name) {
  console.log("Setting profile to:", name);
  chrome.storage.sync.set({ profile: name }, function () {
    console.log("Profile saved successfully:", name);
    // Gửi message đến background để reload
    chrome.runtime.sendMessage(
      {
        msg: "setProfile",
        data: name,
      },
      function (response) {
        console.log("Message sent to background, response:", response);
      }
    );
  });
}

function setProfile() {
  let profile = document.getElementById("profile").value;
  if (profile.trim() === "") {
    alert("Please enter a profile name!");
    return;
  }
  setProfileName(profile);
  alert("Profile set to: " + profile);
  // Refresh popup để hiển thị profile mới
  setTimeout(function () {
    getProfile();
  }, 100);
}

function reconnect() {
  chrome.runtime.sendMessage(
    {
      msg: "reconnect",
    },
    function (response) {
      console.log("Message sent to background, response:", response);
    }
  );
}

const urlParams = new URLSearchParams(window.location.search);
const profile = urlParams.get("setprofile");
if (profile != undefined) {
  setProfileName(profile);
}

const GFORM_PRESET_KEY = "gformPreset";

function readGformPresetFromForm() {
  return {
    formUrl: document.getElementById("gformUrl").value.trim(),
    artist: document.getElementById("gformArtist").value.trim(),
    fansite: document.getElementById("gformFansite").value.trim(),
    contactMail: document.getElementById("gformMail").value.trim(),
    category: document.getElementById("gformCategory").value,
    saveAccountEmail: document.getElementById("gformSaveEmail").checked,
    submit: document.getElementById("gformSubmit").checked,
  };
}

function fillGformForm(preset) {
  document.getElementById("gformUrl").value = preset.formUrl || "";
  document.getElementById("gformArtist").value = preset.artist || "";
  document.getElementById("gformFansite").value = preset.fansite || "";
  document.getElementById("gformMail").value = preset.contactMail || "";
  document.getElementById("gformCategory").value = preset.category || "Booth";
  document.getElementById("gformSaveEmail").checked = Boolean(preset.saveAccountEmail);
  document.getElementById("gformSubmit").checked = Boolean(preset.submit);
}

function loadGformPreset() {
  chrome.storage.local.get(GFORM_PRESET_KEY, function (data) {
    fillGformForm(data && data[GFORM_PRESET_KEY] ? data[GFORM_PRESET_KEY] : {});
  });
}

function saveGformPreset() {
  const preset = readGformPresetFromForm();
  chrome.storage.local.set({ [GFORM_PRESET_KEY]: preset }, function () {
    document.getElementById("gformStatus").textContent = "Đã lưu nội dung.";
  });
}

function runGformFill() {
  const preset = readGformPresetFromForm();
  const status = document.getElementById("gformStatus");
  if (!preset.artist || !preset.fansite || !preset.contactMail || !preset.category) {
    status.textContent = "Điền đủ 4 mục trước khi chạy.";
    return;
  }
  status.textContent = preset.formUrl ? "Đang mở form..." : "Đang điền...";
  chrome.storage.local.set({ [GFORM_PRESET_KEY]: preset });
  chrome.runtime.sendMessage({ msg: "fillGoogleForm", preset: preset }, function (response) {
    if (chrome.runtime.lastError) {
      status.textContent = chrome.runtime.lastError.message;
      return;
    }
    if (!response || !response.ok) {
      const detail = response && response.filled
        ? response.filled.filter((item) => !item.ok).map((item) => item.label + ": " + item.error).join("; ")
        : "";
      status.textContent = (response && response.error) || detail || "Điền form thất bại";
      return;
    }
    status.textContent = response.submitted ? "Đã điền và gửi." : "Đã điền. Chưa gửi.";
  });
}

getProfile();
loadGformPreset();
document.getElementById("btn").addEventListener("click", setProfile);
document.getElementById("reconnect").addEventListener("click", reconnect);
document.getElementById("gformSave").addEventListener("click", saveGformPreset);
document.getElementById("gformFill").addEventListener("click", runGformFill);

// Thêm button debug để kiểm tra storage
document.addEventListener("DOMContentLoaded", function () {
  // Thêm button debug
  let debugBtn = document.createElement("button");
  debugBtn.textContent = "Debug Storage";
  debugBtn.className = "debug-btn";
  debugBtn.onclick = function () {
    chrome.storage.sync.get("profile", function (data) {
      console.log("Debug - Current storage data:", data);
      alert("Storage data: " + JSON.stringify(data));
    });
  };
  document.body.appendChild(debugBtn);
});
