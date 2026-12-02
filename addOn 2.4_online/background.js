let sock;
let reconnectInterval = 1000;
let maxReconnectInterval = 30000;
let reconnectTimer = null;
let currentProfile = null;

function db(action, data, cb, useFile = true) {
  const store = useFile ? chrome.storage.local : chrome.storage.sync;
  store[action.toLowerCase()](data, cb);
}

function load() {
  db("get", "profile", ({ profile }) => {
    if (!profile) {
      profile = "social-post";
      db("set", { profile });
    }
    console.log(`Load saved profile: ${profile}`);
    connect(profile);
  });
}

function scheduleReconnect(profile) {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
  }

  console.log(`[BG] Scheduling reconnect in ${reconnectInterval}ms...`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    console.log(`[BG] Attempting to reconnect...`);
    connect(profile);
  }, reconnectInterval);

  reconnectInterval = Math.min(reconnectInterval * 1.5, maxReconnectInterval);
}

function findTargetTab(hrefMatch, callback) {
  chrome.tabs.query({}, function (allTabs) {
    if (hrefMatch) {
      const matchLower = hrefMatch.toLowerCase();

      let matchedTab = null;
      if (matchLower.includes('x.com')) {
        matchedTab = allTabs.find(t => t.url && t.url.toLowerCase().includes('compose')) ||
                     allTabs.find(t => t.active && t.url && t.url.toLowerCase().includes('x.com')) ||
                     allTabs.slice().reverse().find(t => t.url && t.url.toLowerCase().includes('x.com'));
      } else if (matchLower.includes('instagram.com')) {
        matchedTab = allTabs.find(t => t.active && t.url && t.url.toLowerCase().includes('instagram.com')) ||
                     allTabs.slice().reverse().find(t => t.url && t.url.toLowerCase().includes('instagram.com'));
      } else if (matchLower.includes('youtube.com')) {
        matchedTab = allTabs.find(t => t.url && /youtube\.com\/@[^/]+\/posts/i.test(t.url)) ||
                     allTabs.find(t => t.active && t.url && t.url.toLowerCase().includes('youtube.com')) ||
                     allTabs.slice().reverse().find(t => t.url && t.url.toLowerCase().includes('youtube.com'));
      } else {
        matchedTab = allTabs.slice().reverse().find(t => t.url && t.url.toLowerCase().includes(matchLower));
      }

      if (matchedTab) {
        try { chrome.tabs.update(matchedTab.id, { active: true }); } catch (e) {}
        callback(matchedTab);
        return;
      }
    }

    const currentActive = allTabs.find(t => t.active) || allTabs[allTabs.length - 1];
    callback(currentActive || null);
  });
}

async function executeNativeActionInTab(actionPayloadStr) {
  try {
    let actionObj = null;
    try {
      actionObj = typeof actionPayloadStr === 'object' ? actionPayloadStr : JSON.parse(actionPayloadStr);
    } catch (e) {}

    if (!actionObj || !actionObj.action) {
      if (String(actionPayloadStr).includes('scrape-view-website-link')) {
        const urlMatch = String(actionPayloadStr).match(/https?:\/\/[^"'\s]+/);
        if (urlMatch) actionObj = { action: "PINTEREST_FILL_URL", targetUrl: urlMatch[0] };
      } else if (String(actionPayloadStr).includes('image-from-search-container')) {
        actionObj = { action: "PINTEREST_SELECT_IMAGE" };
      } else if (String(actionPayloadStr).includes('thêm vào pin') || String(actionPayloadStr).includes('ADDED_TO_PIN')) {
        actionObj = { action: "PINTEREST_ADD_PIN" };
      } else if (String(actionPayloadStr).includes('board-dropdown-save-button') || String(actionPayloadStr).includes('PIN_PUBLISHED') || String(actionPayloadStr).includes('Phát hành')) {
        actionObj = { action: "PINTEREST_PUBLISH" };
      }
    }

    if (!actionObj || !actionObj.action) {
      try {
        let evalRes = eval(actionPayloadStr);
        if (evalRes && typeof evalRes.then === 'function') {
          evalRes = await evalRes;
        }
        if (evalRes === undefined || evalRes === null) {
          return JSON.stringify({ ok: true });
        }
        if (typeof evalRes === 'object') {
          return JSON.stringify(evalRes);
        }
        return String(evalRes);
      } catch (evalErr) {
        return JSON.stringify({ ok: false, error: 'Raw JS execution error: ' + evalErr.message });
      }
    }

    const setElementValueSafely = (el, text) => {
      if (!el || text == null) return false;

      try { el.focus?.(); } catch (e) {}
      try { el.click?.(); } catch (e) {}

      if (el.isContentEditable) {
        try {
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(el);
          selection.removeAllRanges();
          selection.addRange(range);
        } catch (e) {}

        const execSuccess = document.execCommand('insertText', false, text);
        if (!execSuccess || !el.innerText.trim()) {
          el.innerText = text;
        }
      } else {
        if (el._valueTracker) {
          try { el._valueTracker.setValue(''); } catch (e) {}
        }

        const proto = el instanceof HTMLTextAreaElement ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
        const valSetter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
        if (valSetter) {
          valSetter.call(el, text);
        } else {
          el.value = text;
        }
      }

      el.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', data: text, bubbles: true, cancelable: true }));
      el.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
      el.dispatchEvent(new Event('blur', { bubbles: true, cancelable: true }));

      return true;
    };

    const findXComposer = () => {
      const editor = document.querySelector('div[data-testid="tweetTextarea_0"]') ||
                     document.querySelector('div[data-testid*="tweetTextarea"]') ||
                     document.querySelector('div[role="textbox"][contenteditable="true"]');
      const scope = editor?.closest('[role="dialog"]') || editor?.closest('form') || document;
      const visible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        const style = window.getComputedStyle(el);
        return rect.width > 8 && rect.height > 8 && style.visibility !== "hidden" && style.display !== "none";
      };
      const candidates = Array.from(scope.querySelectorAll('button,[role="button"]')).filter(visible);
      const postLabel = /^(post|đăng)$/i;
      const button = candidates.find((el) => el.getAttribute("data-testid") === "tweetButton") ||
                     candidates.find((el) => el.getAttribute("data-testid") === "tweetButtonInline") ||
                     candidates.find((el) => postLabel.test((el.innerText || el.textContent || "").trim()));
      const hasProgressBar = !!scope.querySelector('[data-testid="progressBar"], [data-testid="attachments"] [role="progressbar"]');
      return { editor, scope, button, hasProgressBar };
    };

    const pressElement = (el) => {
      el.scrollIntoView({ block: "center" });
      const rect = el.getBoundingClientRect();
      const point = { bubbles: true, cancelable: true, view: window, clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
      el.dispatchEvent(new PointerEvent("pointerdown", point));
      el.dispatchEvent(new MouseEvent("mousedown", point));
      el.dispatchEvent(new PointerEvent("pointerup", point));
      el.dispatchEvent(new MouseEvent("mouseup", point));
      el.click();
    };

    const findYouTubeComposer = () => {
      const box = document.querySelector('ytd-commentbox#commentbox');
      const boxOpen = !!(box && !box.hasAttribute('hidden') && !box.hidden);
      const editorNode = box?.querySelector('#contenteditable-root[contenteditable="true"]') || null;
      const editorRect = editorNode ? editorNode.getBoundingClientRect() : null;
      const editorVisible = !!(boxOpen && editorNode && editorRect.height > 8 && editorRect.width > 8);
      const placeholder = document.querySelector('#commentbox-placeholder') ||
                          document.querySelector('#unopened-dialog');
      const fileInput = box?.querySelector('input[type="file"][name="Filedata"]') ||
                        document.querySelector('ytd-backstage-multi-image-select-renderer input[name="Filedata"]');
      const button = (boxOpen ? box : document).querySelector('#submit-button button') ||
                     document.querySelector('ytd-button-renderer#submit-button button');
      const avatar = document.querySelector('#avatar-btn, button#avatar-btn');
      const signIn = document.querySelector('a[aria-label="Sign in"], a[href*="ServiceLogin"]');
      return {
        box,
        editor: editorVisible ? editorNode : null,
        placeholder,
        fileInput,
        button,
        signedIn: !!avatar && !signIn,
        editorVisible
      };
    };

    const countYouTubePreviews = () => {
      const root = document.querySelector("ytd-commentbox#commentbox") || document;
      const imgs = root.querySelectorAll("#thumbnail-images-container img, #preview img, ytd-backstage-image-preview-renderer img");
      return [...imgs].filter((img) => {
        const src = img.getAttribute("src") || "";
        return src.startsWith("blob:") || src.startsWith("data:") || /ggpht|googleusercontent|ytimg/.test(src);
      }).length;
    };

    switch (actionObj.action) {
      case "PINTEREST_FILL_URL": {
        const targetUrl = actionObj.targetUrl;

        const hasGridImages = document.querySelector('div[data-grid-item-idx]') ||
                              document.querySelector('[data-test-id="image-from-search-container"]');
        if (hasGridImages) {
          return JSON.stringify({ ok: true, status: 'SUBMITTED', alreadyScraped: true });
        }

        let input = document.querySelector('#scrape-view-website-link') ||
                    document.querySelector('input[id*="scrape-view"]') ||
                    document.querySelector('input[placeholder*="trang web"]') ||
                    document.querySelector('input[placeholder*="website"]') ||
                    document.querySelector('input[placeholder*="liên kết"]') ||
                    document.querySelector('input[type="url"]');

        if (!input) {
          const allButtons = Array.from(document.querySelectorAll('button, div[role="button"], span, a'));
          const saveFromSiteBtn = allButtons.find(el => {
            const text = (el.innerText || el.textContent || '').trim().toLowerCase();
            const aria = (el.getAttribute('aria-label') || '').toLowerCase();
            return text.includes('lưu từ') || text.includes('trang web') || text.includes('save from') || aria.includes('save from site') || aria.includes('lưu từ');
          }) || document.querySelector('[data-test-id*="save-from-site"]') || document.querySelector('[data-test-id*="saveFromSite"]');

          if (saveFromSiteBtn) {
            try { saveFromSiteBtn.focus?.(); } catch (e) {}
            try { saveFromSiteBtn.click(); } catch (e) {}
            try { saveFromSiteBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (e) {}
          }

          return JSON.stringify({ ok: false, status: 'WAITING', error: 'Đang mở ô nhập trang web (#scrape-view-website-link)...' });
        }

        setElementValueSafely(input, targetUrl);

        const btn = input.closest('.ADXRXN')?.querySelector('button') ||
                    input.parentElement?.querySelector('button') ||
                    input.closest('form')?.querySelector('button[type="submit"]') ||
                    document.querySelector('button[aria-label="Gửi"]') ||
                    document.querySelector('button[aria-label="Submit"]') ||
                    document.querySelector('button.euRXRl');

        if (btn) {
          try { btn.focus?.(); } catch (e) {}
          try { btn.click(); } catch (e) {}
          try { btn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (e) {}
        }

        try { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); } catch (e) {}
        try { input.dispatchEvent(new KeyboardEvent('keypress', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); } catch (e) {}
        try { input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true })); } catch (e) {}

        try { input.form?.requestSubmit?.(); } catch (e) {}

        return JSON.stringify({ ok: true, status: 'SUBMITTED' });
      }

      case "PINTEREST_TRY_IMAGE": {
        const targetIdx = typeof actionObj.imageIndex === 'number' ? actionObj.imageIndex : 0;

        // 1. If already in Pin Editor, return immediately
        const inEditorCheck = () => !!(document.querySelector('textarea[id*="title"]') ||
                                      document.querySelector('textarea[placeholder*="Cho mọi người"]') ||
                                      document.querySelector('textarea[placeholder*="Tell everyone"]') ||
                                      document.querySelector('[data-test-id="pin-builder-title"]'));
        if (inEditorCheck()) {
          return JSON.stringify({ ok: true, status: 'IN_PIN_EDITOR', imageIndex: targetIdx });
        }

        const safeClick = (el) => {
          if (!el) return;
          try { el.focus?.(); } catch(e) {}
          try { el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window })); } catch(e) {}
          try { el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window })); } catch(e) {}
          try {
            el.click();
          } catch(e) {
            try { el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window })); } catch(e2) {}
          }
        };

        const isPlayOrJunkImage = (el) => {
          if (!el) return false;
          const rawHtml = el.outerHTML || el.innerHTML || '';
          const img = el.tagName === 'IMG' ? el : el.querySelector('img');
          const src = (img?.getAttribute('src') || '') + ' ' + (img?.getAttribute('alt') || '') + ' ' + rawHtml;
          if (src.includes('cGxhe') || src.includes('play_') || src.includes('play.') || src.includes('video-btn') || src.includes('play_430x')) {
            return true;
          }
          const urlMatch = src.match(/[?&]url=([^&"'\s]+)/);
          if (urlMatch && urlMatch[1]) {
            try {
              const decoded = atob(decodeURIComponent(urlMatch[1])).toLowerCase();
              if (decoded.includes('play_') || decoded.includes('play.') || decoded.includes('video')) return true;
            } catch (e) {}
          }
          return false;
        };

        // Helper to locate image container and total available images
        const findImageContainer = (idx) => {
          let allGridItems = Array.from(document.querySelectorAll('div[data-grid-item-idx]'));
          let validGridItems = allGridItems.filter(item => !isPlayOrJunkImage(item));
          if (validGridItems.length > 0) return { container: validGridItems[idx] || null, total: validGridItems.length };

          let allSearchImages = Array.from(document.querySelectorAll('[data-test-id="image-from-search-container"]'));
          let validSearchImages = allSearchImages.filter(item => !isPlayOrJunkImage(item));
          if (validSearchImages.length > 0) return { container: validSearchImages[idx] || null, total: validSearchImages.length };

          let allModalImages = Array.from(document.querySelectorAll('div[role="dialog"] img, div[aria-modal="true"] img, div[id*="scrape"] img, section img')).filter(img => (img.offsetWidth > 40 || img.naturalWidth > 40) && !isPlayOrJunkImage(img));
          if (allModalImages.length > 0) {
            let card = allModalImages[idx]?.closest('div[role="button"]') || allModalImages[idx]?.closest('div[data-grid-item-idx]') || allModalImages[idx];
            return { container: card || null, total: allModalImages.length };
          }

          return { container: null, total: 0 };
        };

        // 2. Poll for images to load (wait up to 7s if total is 0)
        let { container, total } = findImageContainer(targetIdx);
        if (!container && total === 0) {
          const waitStart = Date.now();
          while (Date.now() - waitStart < 7000) {
            await new Promise(r => setTimeout(r, 250));
            const res = findImageContainer(targetIdx);
            container = res.container;
            total = res.total;
            if (container || total > 0) break;
          }
        }

        // 3. If no container found
        if (!container) {
          if (total > 0 && targetIdx >= total) {
            return JSON.stringify({ ok: false, status: 'OUT_OF_BOUNDS', totalImages: total, error: `Đã duyệt hết danh sách ảnh (${total} ảnh).` });
          }
          return JSON.stringify({ ok: false, status: 'GRID_NOT_READY', error: `Chưa thấy danh sách hình ảnh tải về từ URL (index ${targetIdx}).` });
        }

        // 4. Deselect any other selected images
        const otherSelectedCards = Array.from(document.querySelectorAll('div[data-grid-item-idx]')).filter(c => {
          const isSelected = !!(c.querySelector('svg[aria-label="Đã chọn"]') || c.querySelector('svg[aria-label="Selected"]') || (c.querySelector('img')?.alt || '').includes('Bỏ chọn'));
          return isSelected && c !== container;
        });
        for (const card of otherSelectedCards) {
          const clickTarget = card.querySelector('[data-test-id="image-from-search-container"]') || card.querySelector('div[role="button"]') || card.querySelector('img') || card;
          safeClick(clickTarget);
        }
        if (otherSelectedCards.length > 0) {
          await new Promise(r => setTimeout(r, 150));
        }

        // 5. Click to select image if not already selected (single click target)
        const isAlreadySelected = container.querySelector('svg[aria-label="Đã chọn"]') ||
                                  container.querySelector('svg[aria-label="Selected"]') ||
                                  (container.querySelector('img') && (container.querySelector('img').alt || '').includes('Bỏ chọn'));
        if (!isAlreadySelected) {
          const targetElement = container.querySelector('[data-test-id="image-from-search-container"]') ||
                                container.querySelector('div[role="button"]') ||
                                container;
          safeClick(targetElement);
        }

        // 6. Find "Thêm vào Pin" / "Add to pin" button
        const findAddButton = () => {
          let addBtn = document.querySelector('[data-test-id="scrape-view-save-button"]') ||
                       document.querySelector('[data-test-id*="scrape-view"][data-test-id*="save"]') ||
                       document.querySelector('[data-test-id="add-pin-button"]');
          if (!addBtn) {
            const allClickables = Array.from(document.querySelectorAll('button, div[role="button"]'));
            addBtn = allClickables.find(b => {
              const testId = (b.getAttribute('data-test-id') || '').toLowerCase();
              if (testId.includes('board-dropdown') || testId.includes('header')) return false;
              const text = (b.innerText || b.textContent || '').trim().toLowerCase();
              if (text === 'phát hành' || text === 'publish') return false;
              return text.includes('thêm vào pin') || text.includes('thêm') || (text.includes('add') && text.includes('pin')) || text.includes('lưu');
            });
          }
          return addBtn;
        };

        // Wait up to 800ms for button to become enabled
        const btnWaitStart = Date.now();
        while (Date.now() - btnWaitStart < 800) {
          const btn = findAddButton();
          if (btn && !btn.disabled && btn.getAttribute('aria-disabled') !== 'true') {
            break;
          }
          await new Promise(r => setTimeout(r, 80));
        }

        const addBtn = findAddButton();
        if (addBtn) {
          safeClick(addBtn);
        }

        // 7. Fast In-Browser Polling Loop (up to 3500ms, every 100ms)
        const startTime = Date.now();
        let finalResult = null;

        while (Date.now() - startTime < 3500) {
          // Check if in Pin Editor
          if (inEditorCheck()) {
            finalResult = { ok: true, status: 'IN_PIN_EDITOR', imageIndex: targetIdx };
            break;
          }

          // Check for red error banner / aspect ratio error
          const bodyText = (document.body.innerText || document.body.textContent || '').toLowerCase();
          const hasError = bodyText.includes('tỷ lệ khung hình') ||
                           bodyText.includes('không được hỗ trợ') ||
                           bodyText.includes('loại bỏ lỗi') ||
                           bodyText.includes('vui lòng chọn') ||
                           bodyText.includes('unsupported aspect ratio') ||
                           bodyText.includes('invalid aspect ratio');
          if (hasError) {
            finalResult = {
              ok: false,
              status: 'IMAGE_ERROR',
              hasErrorBanner: true,
              error: 'Hình ảnh bị lỗi tỷ lệ khung hình không được hỗ trợ'
            };
            break;
          }

          await new Promise(r => setTimeout(r, 100));
        }

        if (finalResult) {
          return JSON.stringify(finalResult);
        }

        return JSON.stringify({ ok: false, status: 'TIMEOUT', error: `Timeout chờ ảnh index ${targetIdx} chuyển sang Pin Editor.` });
      }

      case "PINTEREST_SELECT_IMAGE": {
        const targetIdx = typeof actionObj.imageIndex === 'number' ? actionObj.imageIndex : 0;

        const isPlayOrJunkImage = (el) => {
          if (!el) return false;
          const img = el.tagName === 'IMG' ? el : el.querySelector('img');
          if (!img) return false;
          const src = (img.getAttribute('src') || '') + ' ' + (img.getAttribute('alt') || '');
          return src.includes('cGxhe') || src.includes('play_') || src.includes('play.');
        };

        const allGridItems = Array.from(document.querySelectorAll('div[data-grid-item-idx]'));
        const validGridItems = allGridItems.filter(item => !isPlayOrJunkImage(item));

        // Deselect any previously selected image if switching
        const selectedSvgs = Array.from(document.querySelectorAll('svg[aria-label="Đã chọn"]'));
        selectedSvgs.forEach(svg => {
          const card = svg.closest('div[role="button"]') || svg.closest('div[data-grid-item-idx]');
          if (card && card !== validGridItems[targetIdx]) {
            try { card.click(); } catch (e) {}
          }
        });

        const container = validGridItems[targetIdx] || allGridItems[targetIdx];

        if (!container) {
          return JSON.stringify({ ok: false, status: 'WAITING', error: `Đang đợi kết quả hình ảnh Pinterest (index ${targetIdx})...` });
        }

        const isAlreadySelected = container.querySelector('svg[aria-label="Đã chọn"]') ||
                                  (container.querySelector('img') && (container.querySelector('img').alt || '').includes('Bỏ chọn'));

        if (isAlreadySelected) {
          return JSON.stringify({ ok: true, status: 'IMAGE_SELECTED', selectedIndex: targetIdx, alreadySelected: true });
        }

        const clickable = container.querySelector('[data-test-id="image-from-search-container"]') ||
                          container.querySelector('div[role="button"]') ||
                          container.querySelector('img') ||
                          container;

        clickable.click();

        return JSON.stringify({ ok: true, status: 'IMAGE_SELECTED', selectedIndex: targetIdx });
      }

      case "PINTEREST_ADD_PIN": {
        const inPinEditor = !!(document.querySelector('textarea[id^="pin-draft-title"]') || document.querySelector('textarea[placeholder*="Cho mọi người"]'));
        if (inPinEditor) {
          return JSON.stringify({ ok: true, status: 'ALREADY_IN_PIN_EDITOR' });
        }

        let addBtn = document.querySelector('[data-test-id="scrape-view-save-button"]') ||
                     document.querySelector('[data-test-id*="scrape-view"][data-test-id*="save"]');

        if (!addBtn) {
          const allClickables = Array.from(document.querySelectorAll('button, div[role="button"]'));
          addBtn = allClickables.find(b => {
            const testId = (b.getAttribute('data-test-id') || '').toLowerCase();
            if (testId.includes('board-dropdown')) return false;

            const text = (b.innerText || b.textContent || '').trim().toLowerCase();
            if (text === 'phát hành' || text === 'publish') return false;

            return text.includes('thêm') || (text.includes('add') && text.includes('pin')) || text.includes('lưu');
          });
        }

        if (!addBtn) {
          return JSON.stringify({ ok: false, status: 'WAITING', error: 'Chưa thấy nút "Thêm vào Pin".' });
        }

        try { addBtn.focus?.(); } catch (e) {}
        try { addBtn.click(); } catch (e) {}
        try { addBtn.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (e) {}

        return JSON.stringify({ ok: true, status: 'CLICKED_ADD_PIN' });
      }

      case "PINTEREST_CHECK_PIN_STATE": {
        // 1. Check if we have transitioned into Pin Editor
        const inPinEditor = !!(document.querySelector('textarea[id*="title"]') ||
                               document.querySelector('textarea[placeholder*="Cho mọi người"]') ||
                               document.querySelector('textarea[placeholder*="Tell everyone"]') ||
                               document.querySelector('[data-test-id="pin-builder-title"]'));

        if (inPinEditor) {
          return JSON.stringify({ ok: true, status: 'IN_PIN_EDITOR' });
        }

        // 2. We are NOT in Pin Editor (still in Scrape Modal). Check for red error banner!
        const bodyText = (document.body.innerText || document.body.textContent || '').toLowerCase();
        const hasError = bodyText.includes('tỷ lệ khung hình') ||
                         bodyText.includes('không được hỗ trợ') ||
                         bodyText.includes('loại bỏ lỗi') ||
                         bodyText.includes('vui lòng chọn') ||
                         bodyText.includes('unsupported aspect ratio') ||
                         bodyText.includes('invalid aspect ratio');

        if (hasError) {
          return JSON.stringify({
            ok: false,
            status: 'IMAGE_ERROR',
            hasErrorBanner: true,
            error: 'Hình ảnh bị lỗi tỷ lệ khung hình không được hỗ trợ'
          });
        }

        return JSON.stringify({ ok: false, status: 'IN_SCRAPE_MODAL' });
      }

      case "PINTEREST_FILL_EDITOR": {
        let { title, description } = actionObj;

        const truncateSmart = (str, maxLen) => {
          if (!str) return "";
          str = String(str).trim();
          if (str.length <= maxLen) return str;
          let cut = str.substring(0, maxLen);
          let lastSpace = cut.lastIndexOf(" ");
          if (lastSpace > 0) cut = cut.substring(0, lastSpace);
          return cut.trim();
        };

        if (description) description = truncateSmart(description, 800);
        if (title) title = truncateSmart(title, 100);

        const isLinkField = (el) => {
          if (!el) return true;
          const id = (el.id || '').toLowerCase();
          const name = (el.name || '').toLowerCase();
          const ph = (el.placeholder || '').toLowerCase();
          const aria = (el.getAttribute('aria-label') || '').toLowerCase();
          return id.includes('link') || id.includes('url') || name.includes('link') || ph.includes('link') || ph.includes('trang web') || ph.includes('đường dẫn') || aria.includes('link');
        };

        const isTitleField = (el) => {
          if (!el) return false;
          const id = (el.id || '').toLowerCase();
          const ph = (el.placeholder || '').toLowerCase();
          return id.includes('title') || ph.includes('tiêu đề') || ph.includes('add a title');
        };

        const isVisible = (el) => {
          if (!el) return false;
          return !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length);
        };

        // --- 1. UNCOLLAPSE & FIND DESCRIPTION INPUT ---
        let descInput = document.querySelector('textarea[id*="description"]') ||
                        document.querySelector('textarea[name="description"]') ||
                        document.querySelector('textarea[placeholder*="Cho mọi người"]') ||
                        document.querySelector('textarea[placeholder*="Tell everyone"]') ||
                        document.querySelector('textarea[placeholder*="mô tả"]') ||
                        document.querySelector('textarea[placeholder*="description"]');

        if (!descInput || !isVisible(descInput) || isLinkField(descInput) || isTitleField(descInput)) {
          const allEls = Array.from(document.querySelectorAll('div, span, p, label, button'));
          const descPlaceholder = allEls.find(el => {
            const text = (el.innerText || el.textContent || '').trim().toLowerCase();
            return (text.includes('cho mọi người') || text.includes('thêm mô tả') || text.includes('tell everyone') || text.includes('add a description') || text.includes('mô tả')) && el.children.length === 0;
          });

          if (descPlaceholder) {
            try { descPlaceholder.focus?.(); } catch (e) {}
            try { descPlaceholder.click(); } catch (e) {}
            try { descPlaceholder.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (e) {}
          } else {
            const titleEl = document.querySelector('textarea[id*="title"]') || document.querySelector('textarea');
            if (titleEl) {
              const parentBox = titleEl.closest('.ADXRXN') || titleEl.parentElement;
              const nextBox = parentBox?.nextElementSibling || parentBox?.parentElement?.nextElementSibling;
              if (nextBox) {
                const target = nextBox.querySelector('div, span, p, textarea') || nextBox;
                try { target.click(); } catch (e) {}
                try { target.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e) {}
              }
            }
          }

          const textareas = Array.from(document.querySelectorAll('textarea, div[contenteditable="true"]'));
          descInput = document.querySelector('textarea[id*="description"]') ||
                      document.querySelector('textarea[name="description"]') ||
                      textareas.find(ta => !isTitleField(ta) && !isLinkField(ta));
        }

        // --- 2. FILL & VERIFY DESCRIPTION ---
        let descFilled = false;
        if (descInput && description && !isLinkField(descInput) && !isTitleField(descInput)) {
          setElementValueSafely(descInput, description);

          let currentVal = (descInput.value || descInput.innerText || descInput.textContent || '').trim();

          if (!currentVal) {
            try { descInput.focus?.(); } catch (e) {}
            try { descInput.click?.(); } catch (e) {}
            try { document.execCommand('insertText', false, description); } catch (e) {}
            currentVal = (descInput.value || descInput.innerText || descInput.textContent || '').trim();
          }

          if (currentVal.length > 0) {
            descFilled = true;
          }
        }

        // --- 3. FILL & VERIFY TITLE ---
        let titleInput = document.querySelector('textarea[id*="title"]') ||
                         document.querySelector('textarea[placeholder*="Thêm tiêu đề"]') ||
                         document.querySelector('textarea[placeholder*="Add a title"]') ||
                         Array.from(document.querySelectorAll('textarea')).find(ta => isTitleField(ta));

        let titleFilled = false;
        if (titleInput && title) {
          setElementValueSafely(titleInput, title);
          const titleVal = (titleInput.value || titleInput.innerText || titleInput.textContent || '').trim();
          if (titleVal.length > 0) {
            titleFilled = true;
          }
        }

        return JSON.stringify({
          ok: descFilled,
          status: descFilled ? 'EDITOR_FILLED' : 'WAITING_FOR_DESC',
          titleFilled,
          descFilled
        });
      }

      case "PINTEREST_SELECT_BOARD": {
        const targetBoard = actionObj.boardName;
        if (!targetBoard) {
          return JSON.stringify({ ok: true, status: 'NO_BOARD_SPECIFIED' });
        }

        // 1. Open board dropdown trigger container
        const isAlreadyOpen = !!(document.querySelector('#pickerSearchField') || document.querySelector('section[aria-label="Bộ lọc bảng"]'));
        if (!isAlreadyOpen) {
          const itemSelected = document.querySelector('[data-test-id="board-dropdown-item-selected"]');
          const dropdownSvg = document.querySelector('svg[aria-label="Mở danh sách thả xuống"]');
          const selectBtn = document.querySelector('[data-test-id="board-dropdown-select-button"]');

          const triggerBox = (itemSelected && itemSelected.closest('.ADXRXN[style*="cursor: pointer"]')) ||
                             (itemSelected && itemSelected.parentElement) ||
                             (dropdownSvg && dropdownSvg.closest('.ADXRXN[style*="cursor: pointer"]')) ||
                             (dropdownSvg && dropdownSvg.parentElement) ||
                             itemSelected ||
                             selectBtn;

          if (triggerBox) {
            try { triggerBox.focus?.(); } catch (e) {}
            try { triggerBox.click(); } catch (e) {}
            try { triggerBox.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (e) {}
            try { if (itemSelected) itemSelected.click(); } catch (e) {}
            try { if (dropdownSvg) dropdownSvg.click(); } catch (e) {}
          }
        }

        // 2. Type targetBoard into search input #pickerSearchField
        const searchInput = document.querySelector('#pickerSearchField') ||
                            document.querySelector('input[placeholder*="Tìm kiếm"]');

        if (searchInput) {
          setElementValueSafely(searchInput, targetBoard);
        }

        // 3. Find matching board row via data-test-id or title or innerText
        let matchedRow = document.querySelector(`[data-test-id="board-row-${targetBoard}"]`);

        if (!matchedRow) {
          const allBoardRows = Array.from(document.querySelectorAll('[data-test-id^="board-row-"]'));
          matchedRow = allBoardRows.find(row => {
            const testId = (row.getAttribute('data-test-id') || '').toLowerCase();
            return testId.includes(targetBoard.toLowerCase());
          });
        }

        if (!matchedRow) {
          const titleEls = Array.from(document.querySelectorAll('div[title]'));
          const titleMatch = titleEls.find(el => (el.getAttribute('title') || '').trim().toLowerCase() === targetBoard.toLowerCase());
          if (titleMatch) {
            matchedRow = titleMatch.closest('[data-test-id^="board-row-"]') || titleMatch.closest('div[role="button"]') || titleMatch;
          }
        }

        if (matchedRow) {
          try { matchedRow.click(); } catch (e) {}
          try { matchedRow.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); } catch (e) {}
          const innerBtn = matchedRow.querySelector('div[role="button"], button');
          if (innerBtn) {
            try { innerBtn.click(); } catch (e) {}
          }

          return JSON.stringify({ ok: true, status: 'BOARD_SELECTED', board: targetBoard });
        } else {
          return JSON.stringify({ ok: false, status: 'BOARD_NOT_FOUND', error: 'Không tìm thấy Bảng Pinterest: ' + targetBoard });
        }
      }

      case "PINTEREST_PUBLISH": {
        let pinUrl = "";
        const findPinUrl = () => {
          const links = Array.from(document.querySelectorAll('a[href*="/pin/"]'));
          const validLink = links.find(a => {
            const href = a.getAttribute('href') || a.href || '';
            return href.includes('/pin/') && !href.includes('pin-builder');
          });
          if (validLink) {
            return validLink.href.startsWith('http') ? validLink.href : 'https://www.pinterest.com' + validLink.getAttribute('href');
          }
          if (window.location.href.includes('/pin/') && !window.location.href.includes('pin-builder')) {
            return window.location.href;
          }
          return "";
        };

        const publishBtn = document.querySelector('[data-test-id="board-dropdown-save-button"]') ||
                           Array.from(document.querySelectorAll('button, div[role="button"]')).find(b => {
                             const text = (b.innerText || b.textContent || '').trim().toLowerCase();
                             return text === 'phát hành' || text === 'publish' || text === 'lưu' || text === 'save';
                           }) ||
                           document.querySelector('button[type="submit"]');

        if (!publishBtn) {
          pinUrl = findPinUrl();
          if (pinUrl) {
            return JSON.stringify({ ok: true, status: 'PIN_PUBLISHED', pinUrl });
          }
          return JSON.stringify({ ok: false, status: 'WAITING', error: 'Chưa thấy nút "Phát hành".' });
        }

        try { publishBtn.click(); } catch (e) {}
        try { publishBtn.dispatchEvent(new MouseEvent('click', { bubbles: true })); } catch (e) {}

        pinUrl = findPinUrl();
        return JSON.stringify({ ok: true, status: 'PIN_PUBLISHED', pinUrl });
      }

      case "PINTEREST_GET_PIN_URL": {
        let pinUrl = "";
        if (window.location.href.includes('/pin/') && !window.location.href.includes('pin-builder')) {
          pinUrl = window.location.href;
        } else {
          const links = Array.from(document.querySelectorAll('a[href*="/pin/"]'));
          const validLink = links.find(a => {
            const href = a.getAttribute('href') || a.href || '';
            return href.includes('/pin/') && !href.includes('pin-builder');
          });
          if (validLink) {
            pinUrl = validLink.href.startsWith('http') ? validLink.href : 'https://www.pinterest.com' + validLink.getAttribute('href');
          }
        }
        return JSON.stringify({ ok: true, status: pinUrl ? 'PIN_URL_FOUND' : 'PIN_URL_NOT_FOUND', pinUrl: pinUrl || "" });
      }

      case "GOOGLE_INDEX_FILL_SEARCH": {
        const targetUrl = actionObj.targetUrl;
        const form = document.querySelector('form.gb_Nd') || document.querySelector('form[role="search"]');
        const searchBtn = document.querySelector('button.gb_Xe') ||
                          document.querySelector('button[aria-label="Search"]') ||
                          (form ? form.querySelector('button[aria-label="Search"]') : null);

        const input =
          document.querySelector('input[jsname="dSO9oc"]') ||
          document.querySelector('input.Ax4B8.ZAGvjd') ||
          document.querySelector('input[aria-label*="Inspect any URL"]') ||
          document.querySelector('input[type="text"][autocomplete="off"]');

        if (!input) {
          return JSON.stringify({ ok: false, error: 'Không tìm thấy ô tìm kiếm (input) trên trang Search Console.' });
        }

        const container = input.closest('.d1dlne') || input.closest('.L6J0Pc');
        if (container) {
          try {
            container.click();
            container.setAttribute('aria-expanded', 'true');
            container.setAttribute('data-expanded', 'true');
          } catch(e) {}
        }

        try {
          input.focus();
          input.click();

          const valueSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value").set;
          valueSetter.call(input, targetUrl);

          input.dispatchEvent(new InputEvent('input', { inputType: 'insertFromPaste', data: targetUrl, bubbles: true, cancelable: true }));
          input.dispatchEvent(new Event('input', { bubbles: true }));
          input.dispatchEvent(new Event('change', { bubbles: true }));

          if (searchBtn) {
            try {
              searchBtn.click();
              searchBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
              searchBtn.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
              searchBtn.dispatchEvent(new MouseEvent('click', { bubbles: true }));
            } catch(e) {}
          }

          ['keydown', 'keypress', 'keyup'].forEach(evtName => {
            input.dispatchEvent(new KeyboardEvent(evtName, {
              key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true
            }));
          });
        } catch(err) {
          return JSON.stringify({ ok: false, error: 'Lỗi gán ô tìm kiếm: ' + err.message });
        }

        return JSON.stringify({ ok: true, status: 'SEARCH_SUBMITTED' });
      }

      case "GOOGLE_INDEX_CHECK_STATE": {
        const bodyText = document.body.innerText || '';
        const cc5fre = document.querySelector('.CC5fre');
        const tD4kDf = document.querySelector('.tD4kDf');
        const isNotOn = (cc5fre && /URL is not on Google/i.test(cc5fre.innerText || cc5fre.textContent)) ||
                        (tD4kDf && /URL is not on Google/i.test(tD4kDf.innerText || tD4kDf.textContent)) ||
                        /URL is not on Google/i.test(bodyText);

        const isOn = /URL is on Google/i.test(bodyText);

        if (isOn) return JSON.stringify({ ok: true, status: 'ON_GOOGLE' });
        if (isNotOn) return JSON.stringify({ ok: true, status: 'NOT_ON_GOOGLE' });
        return JSON.stringify({ ok: true, status: 'LOADING' });
      }

      case "GOOGLE_INDEX_CLICK_REQUEST": {
        const candidates = Array.from(document.querySelectorAll('span, button, div'));
        let reqBtn = null;
        for (const el of candidates) {
          const text = (el.innerText || el.textContent || '').trim();
          if ((text === 'Request indexing' || text === 'Request again') && el.offsetParent !== null) {
            reqBtn = el;
            break;
          }
        }
        if (!reqBtn) {
          reqBtn = document.querySelector('span.cTsG4') || document.querySelector('span.ZaflVd');
        }

        if (!reqBtn) {
          return JSON.stringify({ ok: false, error: 'Không tìm thấy nút Request indexing.' });
        }

        reqBtn.click();
        return JSON.stringify({ ok: true, status: 'REQUEST_CLICKED' });
      }

      case "GOOGLE_INDEX_CONFIRM_MODAL": {
        const bodyText = document.body.innerText || '';
        const isTestingOrRequested = /Testing if live URL can be indexed/i.test(bodyText) ||
                                      /This might take a minute or two/i.test(bodyText) ||
                                      /Indexing requested/i.test(bodyText) ||
                                      /Got it/i.test(bodyText);

        if (isTestingOrRequested) {
          const gotItBtn = Array.from(document.querySelectorAll('button, span')).find(
            el => /^Got it$/i.test((el.innerText || el.textContent || '').trim())
          );
          if (gotItBtn) {
            try { gotItBtn.click(); } catch(e) {}
          }
          return JSON.stringify({ ok: true, status: 'REQUESTED_CONFIRMED' });
        }

        return JSON.stringify({ ok: true, status: 'WAITING_POPUP' });
      }

      case "ETSY_EXTRACT_VARIANTS": {
        try {
          let listingId = "";
          const urlMatch = window.location.href.match(/\/listing\/(\d+)/i);
          if (urlMatch) {
            listingId = urlMatch[1];
          } else if (window.Etsy?.Context?.data?.listingId || window.Etsy?.Context?.data?.listing_id) {
            listingId = String(window.Etsy.Context.data.listingId || window.Etsy.Context.data.listing_id);
          }

          const titleEl = document.querySelector('h1[data-buy-box-listing-title]') ||
                          document.querySelector('h1.wt-text-body') ||
                          document.querySelector('h1');
          const title = (titleEl?.innerText || titleEl?.textContent || '').trim();

          const shopEl = document.querySelector('.lp-shop-header a') ||
                         document.querySelector('[data-appears-component-name="lp_existing_shop_header"] a') ||
                         document.querySelector('a[href*="/shop/"]');
          const shopName = (shopEl?.innerText || shopEl?.textContent || '').trim();

          let price = null;
          let currency = "USD";
          if (window.Etsy?.Context?.data?.listing_price) {
            price = Number(window.Etsy.Context.data.listing_price);
          }
          const priceContainer = document.querySelector('[data-appears-component-name="price"]') ||
                                 document.querySelector('[data-selector="price-only"]');
          const rawPriceText = (priceContainer?.innerText || priceContainer?.textContent || '').trim();

          const variationBlocks = Array.from(document.querySelectorAll('[data-selector="listing-page-variation"], .wt-validation[data-variation-number]'));
          const variations = [];

          const blocksToProcess = variationBlocks.length > 0
            ? variationBlocks
            : Array.from(document.querySelectorAll('select[id*="variation-selector"], select[data-variation-number]')).map(s => s.closest('.wt-validation') || s.parentElement || s);

          for (let i = 0; i < blocksToProcess.length; i++) {
            const block = blocksToProcess[i];
            const labelEl = block.querySelector('label[id*="label-variation-selector"]') ||
                            block.querySelector('label span[data-label]') ||
                            block.querySelector('label');
            const labelName = (labelEl?.innerText || labelEl?.textContent || `Option ${i + 1}`).trim();

            const selectEl = block.tagName === 'SELECT' ? block : block.querySelector('select');
            if (!selectEl) continue;

            const options = [];
            const optionEls = Array.from(selectEl.querySelectorAll('option'));
            for (const opt of optionEls) {
              const val = (opt.value || '').trim();
              const fullText = (opt.innerText || opt.textContent || '').trim();
              if (!val || !fullText || fullText.toLowerCase().includes('select an option') || fullText.toLowerCase().includes('chọn một tùy chọn')) {
                continue;
              }

              let optPrice = null;
              const priceMatch = fullText.match(/\((?:[A-Z]{2,3}\$|\$)\s*([\d,.]+)(?:\s*-\s*(?:[A-Z]{2,3}\$|\$)\s*([\d,.]+))?\)/i);
              if (priceMatch) {
                optPrice = parseFloat(priceMatch[1].replace(/,/g, ''));
              }

              const cleanText = fullText.replace(/\s*\([^)]*\)\s*$/, '').trim();

              options.push({
                valueId: val,
                rawText: fullText,
                name: cleanText,
                price: optPrice
              });
            }

            if (options.length > 0) {
              variations.push({
                variationIndex: i,
                label: labelName,
                options: options
              });
            }
          }

          const ctxData = window.Etsy?.Context?.data || {};
          const imageMap = ctxData.image_ids_by_listing_variation_ids || {};
          const images = Array.from(document.querySelectorAll('img.carousel-image, [data-palette-listing-image] img')).map(img => {
            return img.getAttribute('data-src-zoom-image') || img.getAttribute('src') || '';
          }).filter(Boolean);

          // listing_images from page context (id + url) for Style→image mapping
          const listingImagesRaw = ctxData.listing_images || ctxData.images || [];
          const listingImages = (Array.isArray(listingImagesRaw) ? listingImagesRaw : []).map((img) => {
            const id = img.listing_image_id || img.image_id || img.id || null;
            const url = img.url_fullxfull || img.url_570xN || img.url || img.src || '';
            return id || url ? { id: id ? String(id) : null, url: String(url || ''), rank: img.rank || null } : null;
          }).filter(Boolean);

          const quantityEl = document.querySelector('#listing-page-quantity-select, select[id*="quantity"]');
          const maxQuantity = quantityEl ? Array.from(quantityEl.querySelectorAll('option')).length : (ctxData.available_quantity || 99);

          const pageUrl = window.location.href || '';
          const bodySample = (document.body?.innerText || '').slice(0, 800);
          const removedStates = new Set(['inactive', 'removed', 'expired', 'unavailable', 'hidden']);
          const isCaptcha = /verify you are human|cf-challenge|just a moment/i.test(bodySample)
            || !!document.querySelector('#challenge-form, iframe[src*="captcha"], .g-recaptcha');
          const urlListingId = (pageUrl.match(/\/listing\/(\d+)/i) || [])[1] || '';
          const listingState = String(
            ctxData.listing_state || ctxData.listingState || ctxData.state ||
            ctxData.listing?.state || ctxData.listing?.listing_state || ''
          ).toLowerCase();
          const pageType = String(ctxData.page_type || ctxData.pageType || '');
          const isAvailableFlag = ctxData.is_available ?? ctxData.isAvailable ?? ctxData.listing?.is_available;
          const buyBox = document.querySelector(
            'form.add-to-cart-form, [data-buy-box-add-to-cart-form], [data-add-to-cart-button], [data-selector="add-to-cart-button"]'
          );
          const nlaEl = document.querySelector('.nla-listing-image, h1.nla-listing-title, .nla-listing-title');
          const unavailableNotice = Array.from(document.querySelectorAll('p, .wt-alert, [role="alert"]')).some((el) => {
            if (el.closest('[data-country-error], [data-invalid-country-error], [data-calculate-shipping-cost]')) return false;
            const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
            return /^sorry,?\s*this item is unavailable\.?$/i.test(text)
              || /this listing is unavailable|item is no longer for sale|couldn.?t find that listing|this listing has been removed/i.test(text);
          });
          const isNla = pageType === 'view_unavailable_listing' || !!nlaEl || unavailableNotice;
          const hasBuyBox = !isNla && !!buyBox;
          const hasUnavailableNotice = isNla;
          const hasPrice = !!(rawPriceText || price);
          let availability = 'active';
          let availabilityReason = '';
          let canPurchase = hasBuyBox;
          if (isCaptcha) {
            availability = 'error';
            availabilityReason = 'Captcha';
            canPurchase = false;
          } else if (isNla || (removedStates.has(listingState) && !hasBuyBox)) {
            availability = 'removed';
            availabilityReason = pageType === 'view_unavailable_listing'
              ? 'page_type view_unavailable_listing'
              : (nlaEl ? 'Trang NLA Etsy' : 'Etsy bao listing khong con');
            canPurchase = false;
          } else if (!urlListingId && !listingId) {
            availability = 'removed';
            availabilityReason = 'Trang không còn là listing Etsy';
            canPurchase = false;
          } else if (urlListingId && listingId && urlListingId !== String(listingId)) {
            availability = 'removed';
            availabilityReason = 'URL chuyển sang listing khác';
            canPurchase = false;
          } else if (!hasBuyBox && !hasPrice && variations.length === 0 && pageType !== 'view_listing') {
            availability = 'unknown';
            availabilityReason = 'Không thấy giá hoặc nút mua';
            canPurchase = false;
          }

          if (isCaptcha) {
            return JSON.stringify({
              ok: false,
              isCaptcha: true,
              availability,
              availabilityReason,
              pageUrl,
              listingId,
              title,
              listingState,
              pageType,
              hasBuyBox,
              isNla,
              hasUnavailableNotice,
              canPurchase
            });
          }

          return JSON.stringify({
            ok: true,
            status: 'SUCCESS',
            listingId,
            title,
            shopName,
            price,
            rawPriceText,
            currency,
            maxQuantity,
            variations,
            imageMap,
            listingImages,
            imagesCount: Math.max(images.length, listingImages.length),
            pageUrl,
            availability,
            availabilityReason,
            listingState,
            pageType,
            hasBuyBox,
            isNla,
            hasUnavailableNotice,
            canPurchase,
            isAvailable: isAvailableFlag === undefined ? null : isAvailableFlag
          });
        } catch (extractErr) {
          return JSON.stringify({ ok: false, error: 'ExtractVariants Error: ' + extractErr.message });
        }
      }

      case "X_CHECK_READY": {
        try {
          const editor = document.querySelector('div[data-testid="tweetTextarea_0"]') ||
                         document.querySelector('div[data-testid*="tweetTextarea"]') ||
                         document.querySelector('div[role="textbox"][contenteditable="true"]') ||
                         document.querySelector('div[contenteditable="true"]');
          return JSON.stringify({
            ok: true,
            ready: !!editor,
            currentUrl: window.location.href,
            html: editor ? editor.innerHTML : null
          });
        } catch (e) {
          return JSON.stringify({ ok: false, error: e.message });
        }
      }

      case "INSPECT_PAGE_PERF": {
        try {
          const timing = window.performance.timing;
          const loadTime = timing.loadEventEnd > 0 ? (timing.loadEventEnd - timing.navigationStart) : (Date.now() - timing.navigationStart);
          const resources = window.performance.getEntriesByType('resource');
          const slowResources = resources
            .filter(r => r.duration > 800)
            .map(r => ({ name: r.name.split('?')[0].slice(-60), duration: Math.round(r.duration), type: r.initiatorType }))
            .sort((a, b) => b.duration - a.duration);

          const images = resources.filter(r => r.initiatorType === 'img').length;
          const scripts = resources.filter(r => r.initiatorType === 'script').length;
          const fetches = resources.filter(r => r.initiatorType === 'fetch' || r.initiatorType === 'xmlhttprequest');

          return JSON.stringify({
            ok: true,
            url: window.location.href,
            readyState: document.readyState,
            loadTimeMs: loadTime,
            totalResources: resources.length,
            imagesCount: images,
            scriptsCount: scripts,
            fetchesCount: fetches.length,
            slowResources: slowResources.slice(0, 10),
            domNodeCount: document.querySelectorAll('*').length
          });
        } catch (e) {
          return JSON.stringify({ ok: false, error: e.message });
        }
      }

      case "INSPECT_PAGE_DETAILS": {
        try {
          const imgs = Array.from(document.querySelectorAll('img'));
          const loadingImgs = imgs.filter(img => !img.complete);
          const brokenImgs = imgs.filter(img => img.complete && img.naturalWidth === 0);

          const swatches = document.querySelectorAll('.tp-box-swatch-item, .tp-color-swatch-item');
          const hiddenSwatches = document.querySelectorAll('.tp-box-swatch-item.is-hidden, .tp-color-swatch-item.is-hidden');

          return JSON.stringify({
            ok: true,
            url: window.location.href,
            readyState: document.readyState,
            totalImages: imgs.length,
            loadingImagesCount: loadingImgs.length,
            brokenImagesCount: brokenImgs.length,
            loadingImagesSrc: loadingImgs.slice(0, 5).map(img => (img.src || img.getAttribute('data-src') || '').slice(-60)),
            totalSwatches: swatches.length,
            hiddenSwatches: hiddenSwatches.length,
            visibleSwatches: swatches.length - hiddenSwatches.length
          });
        } catch (e) {
          return JSON.stringify({ ok: false, error: e.message });
        }
      }

      case "X_GET_LATEST_POST_TEXT": {
        try {
          const tweetTextEl = document.querySelector('div[data-testid="tweetText"]');
          return JSON.stringify({
            ok: true,
            text: tweetTextEl ? tweetTextEl.innerText : null,
            html: tweetTextEl ? tweetTextEl.innerHTML : null
          });
        } catch (e) {
          return JSON.stringify({ ok: false, error: e.message });
        }
      }

      case "X_FILL_POST": {
        try {
          const editor = document.querySelector('div[data-testid="tweetTextarea_0"]') ||
                         document.querySelector('div[data-testid*="tweetTextarea"]') ||
                         document.querySelector('div[role="textbox"][contenteditable="true"]') ||
                         document.querySelector('div[contenteditable="true"]');
          if (!editor) {
            return JSON.stringify({ ok: false, error: "Không tìm thấy ô soạn thảo trên X (tweetTextarea_0)" });
          }

          // 1. Fully activate editor via pointer events & focus
          editor.scrollIntoView({ block: 'center' });
          editor.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true, view: window }));
          editor.dispatchEvent(new MouseEvent('mouseup', { bubbles: true, cancelable: true, view: window }));
          editor.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window }));
          editor.focus();

          const textToFill = String(actionObj.text || '');

          // 2. Select all if there is existing text so paste cleanly replaces it
          try {
            document.execCommand('selectAll', false, null);
          } catch (selErr) {}

          // 3. Dispatch native ClipboardEvent paste with DataTransfer to preserve newlines & blocks
          let pasteSuccess = false;
          try {
            const dt = new DataTransfer();
            dt.setData('text/plain', textToFill);
            const pasteEvt = new ClipboardEvent('paste', {
              bubbles: true,
              cancelable: true,
              clipboardData: dt
            });
            editor.dispatchEvent(pasteEvt);
            await new Promise(r => setTimeout(r, 200));

            if ((editor.innerText || '').trim().length > 0) {
              pasteSuccess = true;
            }
          } catch (pErr) {}

          // Fallback if paste was blocked:
          if (!pasteSuccess) {
            const lines = textToFill.split('\n');
            for (let i = 0; i < lines.length; i++) {
              if (i > 0) {
                document.execCommand('insertParagraph', false, null);
              }
              if (lines[i]) {
                document.execCommand('insertText', false, lines[i]);
              }
            }
            editor.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true }));
            editor.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
          }

          // 6. Multi-image attachment via DataTransfer (up to 4 images — X platform max)
          let imageAttached = false;
          let imageError = null;
          let imagesCount = 0;

          const rawB64List = Array.isArray(actionObj.imagesBase64) && actionObj.imagesBase64.length > 0
            ? actionObj.imagesBase64
            : (actionObj.imageBase64 ? [actionObj.imageBase64] : []);

          const rawUrlList = Array.isArray(actionObj.imageUrls) && actionObj.imageUrls.length > 0
            ? actionObj.imageUrls
            : (actionObj.imageUrl ? [actionObj.imageUrl] : []);

          const b64ToBlob = (b64String) => {
            const parts = b64String.split(';base64,');
            const contentType = (parts[0] && parts[0].split(':')[1]) || 'image/jpeg';
            const b64Payload = parts[1] || parts[0];
            const raw = atob(b64Payload);
            const rawLength = raw.length;
            const uInt8Array = new Uint8Array(rawLength);
            for (let i = 0; i < rawLength; ++i) {
              uInt8Array[i] = raw.charCodeAt(i);
            }
            return new Blob([uInt8Array], { type: contentType });
          };

          if (rawB64List.length > 0 || rawUrlList.length > 0) {
            try {
              const fileInput = document.querySelector('input[data-testid="fileInput"]') ||
                                document.querySelector('input[type="file"][accept*="image"]');
              if (fileInput) {
                const dtImg = new DataTransfer();
                const totalTarget = Math.max(rawB64List.length, rawUrlList.length);
                const maxImages = Math.min(totalTarget, 4); // X cho phép tối đa 4 ảnh / post

                for (let i = 0; i < maxImages; i++) {
                  let imgBlob = null;
                  if (rawB64List[i]) {
                    try {
                      imgBlob = b64ToBlob(rawB64List[i]);
                    } catch (convErr) {
                      imageError = (imageError ? imageError + "; " : "") + `Base64[${i}] err: ${convErr.message}`;
                    }
                  } else if (rawUrlList[i] && !rawUrlList[i].startsWith('data:')) {
                    try {
                      const imgRes = await fetch(rawUrlList[i]);
                      imgBlob = await imgRes.blob();
                    } catch (fErr) {
                      imageError = (imageError ? imageError + "; " : "") + `Fetch[${i}] err: ${fErr.message}`;
                    }
                  }

                  if (imgBlob) {
                    const ext = imgBlob.type && imgBlob.type.includes('png') ? 'png' : 'jpg';
                    const file = new File([imgBlob], `product_image_${i + 1}.${ext}`, { type: imgBlob.type || "image/jpeg" });
                    dtImg.items.add(file);
                    imagesCount++;
                  }
                }

                if (imagesCount > 0) {
                  fileInput.files = dtImg.files;
                  fileInput.dispatchEvent(new Event('change', { bubbles: true }));
                  imageAttached = true;
                }
              }
            } catch (imgErr) {
              imageError = imgErr.message;
            }
          }

          const fullText = (editor.innerText || editor.textContent || '');
          return JSON.stringify({
            ok: true,
            status: "FILLED",
            textLength: fullText.length,
            actualText: fullText.slice(0, 100),
            imageAttached,
            imagesCount,
            imageError
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: 'X_FILL_POST Error: ' + err.message });
        }
      }

      case "X_CHECK_BUTTON_ENABLED": {
        try {
          const { editor, button, hasProgressBar } = findXComposer();
          if (!button) {
            return JSON.stringify({ ok: true, canPost: false, error: "Nút Post chưa xuất hiện trong khung soạn" });
          }

          const isDisabled = button.disabled || button.getAttribute("aria-disabled") === "true" || hasProgressBar;
          const currentText = editor ? (editor.innerText || editor.textContent || "").trim() : "";

          return JSON.stringify({
            ok: true,
            canPost: !isDisabled && currentText.length > 0,
            isDisabled,
            hasProgressBar,
            btnText: (button.innerText || button.textContent || "").trim(),
            currentTextLength: currentText.length,
            currentTextPreview: currentText.slice(0, 80),
            currentUrl: window.location.href
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "X_CHECK_BUTTON_ENABLED Error: " + err.message });
        }
      }

      case "X_PUBLISH": {
        try {
          const { editor, button, hasProgressBar } = findXComposer();
          if (!button) {
            return JSON.stringify({ ok: false, error: "Không tìm thấy nút Post trong khung soạn" });
          }

          const isDisabled = button.disabled || button.getAttribute("aria-disabled") === "true" || hasProgressBar;
          if (isDisabled) {
            return JSON.stringify({ ok: false, error: hasProgressBar ? "Ảnh vẫn đang tải" : "Nút Post đang bị mờ/disabled" });
          }

          if (editor) {
            editor.focus();
            editor.dispatchEvent(new KeyboardEvent("keydown", {
              key: "Enter",
              code: "Enter",
              keyCode: 13,
              which: 13,
              bubbles: true,
              cancelable: true,
              ctrlKey: true,
              metaKey: true
            }));
          }
          pressElement(button);
          return JSON.stringify({ ok: true, status: "CLICKED", btnText: (button.innerText || "").trim() });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "X_PUBLISH Error: " + err.message });
        }
      }

      case "X_CHECK_POST_SUCCESS": {
        try {
          const editor = document.querySelector('div[data-testid="tweetTextarea_0"]');
          const editorText = editor ? (editor.innerText || editor.textContent || "").trim() : "";
          const toast = document.querySelector('[data-testid="toast"]');
          const toastText = toast ? toast.innerText.toLowerCase() : "";
          const hasSuccessToast = toastText.includes("sent") || toastText.includes("posted") || toastText.includes("đã gửi");
          const editorCleared = !editor || editorText.length === 0;

          if (hasSuccessToast || editorCleared) {
            return JSON.stringify({ ok: true, status: "SUCCESS", editorCleared, hasSuccessToast });
          }

          return JSON.stringify({ ok: true, status: "WAITING", editorTextLength: editorText.length });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "X_CHECK_POST_SUCCESS Error: " + err.message });
        }
      }

      case "INSTAGRAM_CHECK_READY": {
        try {
          const isLoginPage = !!document.querySelector('input[name="username"]');
          if (isLoginPage) {
            return JSON.stringify({ ok: false, error: "Tài khoản Instagram chưa đăng nhập trên trình duyệt" });
          }

          const existingDialog = document.querySelector('div[role="dialog"][aria-label*="Create new post"]') ||
                                 document.querySelector('div[role="dialog"][aria-label*="Tạo bài viết mới"]') ||
                                 document.querySelector('div[role="dialog"]');
          if (existingDialog) {
            return JSON.stringify({ ok: true, ready: true, modalOpen: true });
          }

          // Tìm nút Create (+) ở thanh sidebar
          const createBtn = document.querySelector('svg[aria-label="New post"]')?.closest('a, button, div[role="button"]') ||
                            document.querySelector('svg[aria-label="Create"]')?.closest('a, button, div[role="button"]') ||
                            document.querySelector('svg[aria-label="Tạo"]')?.closest('a, button, div[role="button"]') ||
                            document.querySelector('svg[aria-label="Bài viết mới"]')?.closest('a, button, div[role="button"]') ||
                            Array.from(document.querySelectorAll('a, button, div[role="button"]')).find(el => {
                              const txt = (el.innerText || el.textContent || '').trim().toLowerCase();
                              return (txt === 'create' || txt === 'tạo') && el.querySelector('svg');
                            });

          if (createBtn) {
            pressElement(createBtn);
            // Nếu Instagram mở menu con chọn "Post" (Bài viết) / "Live video"
            setTimeout(() => {
              const subItems = Array.from(document.querySelectorAll('span, div[role="button"], a, button'));
              const postMenu = subItems.find(el => /^(post|bài viết)$/i.test((el.innerText || el.textContent || '').trim()));
              if (postMenu) pressElement(postMenu);
            }, 350);
            return JSON.stringify({ ok: true, ready: true, modalOpen: false, clickedCreate: true });
          }

          return JSON.stringify({ ok: true, ready: true, modalOpen: false, error: "Chưa tìm thấy nút Create ở sidebar" });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_CHECK_READY Error: " + err.message });
        }
      }

      case "INSTAGRAM_CHECK_STEP": {
        try {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return JSON.stringify({ ok: true, step: "NO_MODAL" });

          const text = (dialog.innerText || dialog.textContent || '');
          if (text.includes("Your post has been shared") || text.includes("Đã chia sẻ bài viết của bạn") || !!dialog.querySelector('svg[aria-label="Animated checkmark"]')) {
            return JSON.stringify({ ok: true, step: "SUCCESS" });
          }
          if (text.includes("Sharing") || text.includes("Đang chia sẻ")) {
            return JSON.stringify({ ok: true, step: "SHARING" });
          }

          const buttons = Array.from(dialog.querySelectorAll('button, div[role="button"]'));
          const hasShareBtn = buttons.some(b => /^(share|chia sẻ)$/i.test((b.innerText || b.textContent || '').trim()));
          const hasCaptionBox = !!(dialog.querySelector('div[aria-label*="caption"]') || dialog.querySelector('div[aria-label*="chú thích"]') || dialog.querySelector('div[role="textbox"][contenteditable="true"]'));
          if (hasShareBtn || hasCaptionBox) {
            return JSON.stringify({ ok: true, step: "CAPTION", hasShareBtn, hasCaptionBox });
          }

          const hasNextBtn = buttons.some(b => /^(next|tiếp)$/i.test((b.innerText || b.textContent || '').trim()));
          if (hasNextBtn) {
            if (text.includes("Filters") || text.includes("Bộ lọc") || text.includes("Chỉnh sửa") || text.includes("Edit") || text.includes("Adjustments")) {
              return JSON.stringify({ ok: true, step: "FILTER", hasNextBtn: true });
            }
            return JSON.stringify({ ok: true, step: "CROP", hasNextBtn: true });
          }

          const fileInput = dialog.querySelector('input[type="file"]') || document.querySelector('form[enctype="multipart/form-data"] input[type="file"]');
          if (fileInput || text.includes("Drag photos and videos here") || text.includes("Kéo ảnh và video vào đây")) {
            return JSON.stringify({ ok: true, step: "UPLOAD", hasFileInput: !!fileInput });
          }

          return JSON.stringify({ ok: true, step: "UNKNOWN", textPreview: text.slice(0, 100) });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_CHECK_STEP Error: " + err.message });
        }
      }

      case "INSTAGRAM_UPLOAD_MEDIA": {
        try {
          const dialog = document.querySelector('div[role="dialog"]');
          const fileInput = dialog?.querySelector('input[type="file"]') ||
                            document.querySelector('form[enctype="multipart/form-data"] input[type="file"]') ||
                            document.querySelector('input.x1s85apg[type="file"]') ||
                            document.querySelector('input[accept*="image/avif"]') ||
                            document.querySelector('input[type="file"][accept*="image"]');

          if (!fileInput) {
            return JSON.stringify({ ok: false, error: "Không tìm thấy thẻ input[type='file'] của modal Instagram" });
          }

          const rawB64List = Array.isArray(actionObj.imagesBase64) && actionObj.imagesBase64.length > 0
            ? actionObj.imagesBase64
            : (actionObj.imageBase64 ? [actionObj.imageBase64] : []);

          const rawUrlList = Array.isArray(actionObj.imageUrls) && actionObj.imageUrls.length > 0
            ? actionObj.imageUrls
            : (actionObj.imageUrl ? [actionObj.imageUrl] : []);

          const b64ToBlob = (b64String) => {
            const parts = b64String.split(';base64,');
            const contentType = (parts[0] && parts[0].split(':')[1]) || 'image/jpeg';
            const b64Payload = parts[1] || parts[0];
            const raw = atob(b64Payload);
            const rawLength = raw.length;
            const uInt8Array = new Uint8Array(rawLength);
            for (let i = 0; i < rawLength; ++i) {
              uInt8Array[i] = raw.charCodeAt(i);
            }
            return new Blob([uInt8Array], { type: contentType });
          };

          const dt = new DataTransfer();
          let count = 0;
          const totalTarget = Math.max(rawB64List.length, rawUrlList.length);
          const maxImages = Math.min(totalTarget, 10); // Instagram hỗ trợ carousel tối đa 10 ảnh

          for (let i = 0; i < maxImages; i++) {
            let imgBlob = null;
            if (rawB64List[i]) {
              try {
                imgBlob = b64ToBlob(rawB64List[i]);
              } catch (convErr) {}
            } else if (rawUrlList[i] && !rawUrlList[i].startsWith('data:')) {
              try {
                const imgRes = await fetch(rawUrlList[i]);
                imgBlob = await imgRes.blob();
              } catch (fErr) {}
            }

            if (imgBlob) {
              const ext = imgBlob.type && imgBlob.type.includes('png') ? 'png' : 'jpg';
              const file = new File([imgBlob], `instagram_photo_${i + 1}.${ext}`, { type: imgBlob.type || "image/jpeg" });
              dt.items.add(file);
              count++;
            }
          }

          if (count === 0) {
            return JSON.stringify({ ok: false, error: "Không có dữ liệu ảnh hợp lệ để tải lên Instagram" });
          }

          fileInput.files = dt.files;
          fileInput.dispatchEvent(new Event('change', { bubbles: true }));
          fileInput.dispatchEvent(new InputEvent('change', { bubbles: true }));

          return JSON.stringify({ ok: true, status: "MEDIA_ATTACHED", imagesCount: count });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_UPLOAD_MEDIA Error: " + err.message });
        }
      }

      case "INSTAGRAM_CLICK_NEXT": {
        try {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return JSON.stringify({ ok: false, error: "Không tìm thấy modal Instagram" });

          const buttons = Array.from(dialog.querySelectorAll('button, div[role="button"]'));
          const nextBtn = buttons.find(b => /^(next|tiếp)$/i.test((b.innerText || b.textContent || '').trim()));

          if (!nextBtn) {
            return JSON.stringify({ ok: false, error: "Nút Next (Tiếp) chưa xuất hiện trong header modal" });
          }

          pressElement(nextBtn);
          return JSON.stringify({ ok: true, status: "NEXT_CLICKED" });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_CLICK_NEXT Error: " + err.message });
        }
      }

      case "INSTAGRAM_FILL_CAPTION": {
        try {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return JSON.stringify({ ok: false, error: "Không tìm thấy modal Instagram (div[role='dialog'])" });

          // 1. Tìm ô soạn Lexical Editor
          const editor = dialog.querySelector('div[data-lexical-editor="true"]') ||
                         dialog.querySelector('div[aria-label="Add a caption..."]') ||
                         dialog.querySelector('div[aria-placeholder="Add a caption..."]') ||
                         dialog.querySelector('div[aria-label*="caption" i]') ||
                         dialog.querySelector('div[aria-label*="chú thích" i]') ||
                         dialog.querySelector('div[role="textbox"][contenteditable="true"]') ||
                         dialog.querySelector('div[contenteditable="true"]');

          if (!editor) {
            return JSON.stringify({ ok: false, error: "Không tìm thấy ô soạn caption (Lexical Editor) trên Instagram" });
          }

          const textToFill = String(actionObj.caption || '').trimEnd();
          if (!textToFill.trim()) {
            return JSON.stringify({ ok: false, error: "Nội dung caption trống" });
          }

          editor.scrollIntoView({ block: 'center' });
          editor.focus();

          let appliedMethod = "";

          // --- CÁCH 1: Lexical Instance parseEditorState & setEditorState (khả dụng trong world: "MAIN") ---
          if (editor.__lexicalEditor) {
            try {
              const lexical = editor.__lexicalEditor;
              const lines = textToFill.split('\n');
              const paragraphNodes = lines.map(line => {
                if (line.length > 0) {
                  return {
                    children: [
                      {
                        detail: 0,
                        format: 0,
                        mode: "normal",
                        style: "",
                        text: line,
                        type: "text",
                        version: 1
                      }
                    ],
                    direction: "ltr",
                    format: "",
                    indent: 0,
                    type: "paragraph",
                    version: 1
                  };
                } else {
                  return {
                    children: [],
                    direction: "ltr",
                    format: "",
                    indent: 0,
                    type: "paragraph",
                    version: 1
                  };
                }
              });

              const stateJSON = {
                root: {
                  children: paragraphNodes,
                  direction: "ltr",
                  format: "",
                  indent: 0,
                  type: "root",
                  version: 1
                }
              };

              const parsedState = lexical.parseEditorState(JSON.stringify(stateJSON));
              lexical.setEditorState(parsedState);
              appliedMethod = "LEXICAL_INSTANCE_STATE";

              // BƯỚC ĐỒNG BỘ REACT STATE CỰC KỲ QUAN TRỌNG:
              // setEditorState chỉ cập nhật Lexical view, ta cần kích hoạt native browser input
              // để React component cha của Instagram nhận diện và lưu caption vào Relay mutation state!
              try {
                editor.focus();
                const sel = window.getSelection();
                const range = document.createRange();
                range.selectNodeContents(editor);
                range.collapse(false);
                sel.removeAllRanges();
                sel.addRange(range);

                // Kích hoạt native browser input: gõ 1 space rồi xoá ngay
                document.execCommand('insertText', false, ' ');
                document.execCommand('delete', false, null);
              } catch (e) {}

              try {
                editor.dispatchEvent(new InputEvent('input', { bubbles: true, cancelable: true, inputType: 'insertText' }));
                editor.dispatchEvent(new Event('input', { bubbles: true, cancelable: true }));
                editor.dispatchEvent(new Event('change', { bubbles: true, cancelable: true }));
              } catch (e) {}
            } catch (lexErr) {
              console.warn("Lexical parseEditorState error:", lexErr);
            }
          }

          // --- CÁCH 2: ClipboardEvent 'paste' kèm DataTransfer (dự phòng) ---
          if (!appliedMethod) {
            try {
              editor.focus();
              const dt = new DataTransfer();
              dt.setData('text/plain', textToFill);
              const pasteEvt = new ClipboardEvent('paste', {
                bubbles: true,
                cancelable: true,
                composed: true,
                clipboardData: dt
              });
              editor.dispatchEvent(pasteEvt);
              appliedMethod = "CLIPBOARD_DATA_TRANSFER";
            } catch (pErr) {}
          }

          // --- CÁCH 3: React Props onPaste (qua React Fiber Props) ---
          if (!appliedMethod) {
            try {
              const reactPropsKey = Object.keys(editor).find(k => k.startsWith('__reactProps$'));
              if (reactPropsKey && editor[reactPropsKey]?.onPaste) {
                const dt = new DataTransfer();
                dt.setData('text/plain', textToFill);
                editor[reactPropsKey].onPaste({
                  clipboardData: dt,
                  preventDefault: () => {},
                  stopPropagation: () => {},
                  nativeEvent: new ClipboardEvent('paste', { clipboardData: dt })
                });
                appliedMethod = "REACT_PROPS_ONPASTE";
              }
            } catch (rErr) {}
          }

          // --- CÁCH 4: Range Selection + insertText ---
          if (!appliedMethod) {
            try {
              const p = editor.querySelector('p') || editor;
              const sel = window.getSelection();
              const range = document.createRange();
              range.selectNodeContents(p);
              range.collapse(false);
              sel.removeAllRanges();
              sel.addRange(range);
              document.execCommand('insertText', false, textToFill);
              appliedMethod = "NATIVE_EXEC_COMMAND";
            } catch (cmdErr) {}
          }

          // Commit dữ liệu qua blur
          try {
            editor.dispatchEvent(new FocusEvent('blur', { bubbles: true, cancelable: true }));
            editor.blur();
          } catch (e) {}

          await new Promise(r => setTimeout(r, 400));

          // Đọc bộ đếm ký tự (ví dụ: "1,250/2,200")
          let charCounterNum = -1;
          try {
            const spans = Array.from(dialog.querySelectorAll('span'));
            const cSpan = spans.find(s => /\b\d{1,4}(,\d{3})*\s*\/\s*2[,.]?200\b/.test((s.innerText || s.textContent || '').trim()));
            if (cSpan) {
              const m = (cSpan.innerText || cSpan.textContent || '').match(/([\d,]+)\s*\/\s*2[,.]?200/);
              if (m) charCounterNum = parseInt(m[1].replace(/,/g, ''), 10);
            }
          } catch (e) {}

          const currentText = (editor.innerText || editor.textContent || '').trim();
          const hasLexicalNodes = !!editor.querySelector('span[data-lexical-text="true"]');

          return JSON.stringify({
            ok: Boolean(hasLexicalNodes || currentText.length > 0 || charCounterNum > 0),
            status: "CAPTION_FILLED",
            method: appliedMethod,
            hasLexicalNodes: hasLexicalNodes,
            charCounter: charCounterNum,
            textLength: currentText.length,
            textPreview: currentText.slice(0, 150)
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_FILL_CAPTION Error: " + err.message });
        }
      }

      case "INSTAGRAM_PUBLISH": {
        try {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) return JSON.stringify({ ok: false, error: "Không tìm thấy modal Instagram" });

          // 1. Đảm bảo editor đã blur để React form commit state
          const editor = dialog.querySelector('div[data-lexical-editor="true"]') ||
                         dialog.querySelector('div[role="textbox"]');
          if (editor) {
            try {
              editor.blur();
              editor.dispatchEvent(new FocusEvent('blur', { bubbles: true, cancelable: true }));
            } catch (e) {}
          }

          await new Promise(r => setTimeout(r, 300));

          // 2. Tìm nút Share
          const buttons = Array.from(dialog.querySelectorAll('button, div[role="button"]'));
          let shareBtn = buttons.find(b => /^(share|chia sẻ)$/i.test((b.innerText || b.textContent || '').trim()));

          if (!shareBtn) {
            return JSON.stringify({ ok: false, error: "Nút Share (Chia sẻ) chưa xuất hiện" });
          }

          // Chờ nếu nút Share đang bị aria-disabled="true"
          for (let i = 0; i < 5; i++) {
            if (shareBtn.getAttribute('aria-disabled') === 'true' || shareBtn.disabled) {
              await new Promise(r => setTimeout(r, 300));
            } else {
              break;
            }
          }

          pressElement(shareBtn);
          try { shareBtn.click(); } catch (e) {}

          const editorTextAfter = editor ? (editor.innerText || editor.textContent || '').trim() : '';
          return JSON.stringify({
            ok: true,
            status: "SHARE_CLICKED",
            textLengthAtPublish: editorTextAfter.length
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_PUBLISH Error: " + err.message });
        }
      }

      case "INSTAGRAM_CHECK_POST_SUCCESS": {
        try {
          const dialog = document.querySelector('div[role="dialog"]');
          if (!dialog) {
            return JSON.stringify({ ok: true, status: "SUCCESS", message: "Hộp thoại modal đã đóng hoàn tất" });
          }

          const text = (dialog.innerText || dialog.textContent || '');
          const isSuccess = text.includes("Your post has been shared") ||
                            text.includes("Đã chia sẻ bài viết của bạn") ||
                            !!dialog.querySelector('svg[aria-label="Animated checkmark"]');

          if (isSuccess) {
            const linkEl = dialog.querySelector('a[href*="/p/"]') || dialog.querySelector('a[href*="/reel/"]');
            const postUrl = linkEl ? (linkEl.href.startsWith('http') ? linkEl.href : 'https://www.instagram.com' + linkEl.getAttribute('href')) : null;

            const closeBtn = dialog.querySelector('svg[aria-label="Close"]')?.closest('button, div[role="button"]') ||
                             dialog.querySelector('svg[aria-label="Đóng"]')?.closest('button, div[role="button"]');
            if (closeBtn) closeBtn.click();

            return JSON.stringify({ ok: true, status: "SUCCESS", postUrl });
          }

          const isSharing = text.includes("Sharing") || text.includes("Đang chia sẻ");
          return JSON.stringify({ ok: true, status: isSharing ? "SHARING" : "WAITING", textSnippet: text.slice(0, 80) });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "INSTAGRAM_CHECK_POST_SUCCESS Error: " + err.message });
        }
      }

      case "YOUTUBE_CHECK_READY": {
        try {
          const { editor, placeholder, signedIn } = findYouTubeComposer();
          const onPosts = /\/posts\/?($|\?)/.test(window.location.pathname) || window.location.href.includes("/posts");
          if (!signedIn) {
            return JSON.stringify({ ok: true, ready: false, reason: "Tài khoản YouTube chưa đăng nhập" });
          }
          if (!onPosts && !editor && !placeholder) {
            return JSON.stringify({ ok: true, ready: false, reason: "Chưa ở tab Community posts", currentUrl: window.location.href });
          }
          return JSON.stringify({
            ok: true,
            ready: true,
            composerOpen: !!editor,
            hasPlaceholder: !!placeholder,
            currentUrl: window.location.href
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_CHECK_READY Error: " + err.message });
        }
      }

      case "YOUTUBE_OPEN_CREATION": {
        try {
          let state = findYouTubeComposer();
          if (!state.editorVisible && state.placeholder) {
            pressElement(state.placeholder);
            state.placeholder.click();
            for (let i = 0; i < 12 && !state.editorVisible; i++) {
              await new Promise((r) => setTimeout(r, 250));
              state = findYouTubeComposer();
            }
          }
          return JSON.stringify({
            ok: state.editorVisible,
            composerReady: state.editorVisible,
            error: state.editorVisible ? "" : "Hộp soạn Community post vẫn đang đóng"
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_OPEN_CREATION Error: " + err.message });
        }
      }

      case "YOUTUBE_FILL_TEXT": {
        try {
          const { editor } = findYouTubeComposer();
          if (!editor) {
            return JSON.stringify({ ok: false, error: "Ô soạn thảo YouTube chưa mở" });
          }
          const textToFill = String(actionObj.text || "");
          editor.scrollIntoView({ block: "center" });
          pressElement(editor);
          editor.focus();
          const selection = window.getSelection();
          const range = document.createRange();
          range.selectNodeContents(editor);
          selection.removeAllRanges();
          selection.addRange(range);

          let fullText = "";
          try {
            const dt = new DataTransfer();
            dt.setData("text/plain", textToFill);
            editor.dispatchEvent(new ClipboardEvent("paste", {
              bubbles: true,
              cancelable: true,
              clipboardData: dt
            }));
            await new Promise((r) => setTimeout(r, 200));
            fullText = (editor.innerText || editor.textContent || "").trim();
          } catch (e) {}

          if (!fullText) {
            try { document.execCommand("selectAll", false, null); } catch (e) {}
            try { document.execCommand("delete", false, null); } catch (e) {}
            const lines = textToFill.split("\n");
            for (let i = 0; i < lines.length; i++) {
              if (i > 0) {
                const broke = document.execCommand("insertLineBreak", false, null);
                if (!broke) document.execCommand("insertParagraph", false, null);
              }
              if (lines[i]) document.execCommand("insertText", false, lines[i]);
            }
            fullText = (editor.innerText || editor.textContent || "").trim();
          }

          if (!fullText) {
            const lines = textToFill.split("\n");
            editor.replaceChildren();
            lines.forEach((line, i) => {
              if (i > 0) editor.appendChild(document.createElement("br"));
              if (line) editor.appendChild(document.createTextNode(line));
            });
            editor.dispatchEvent(new InputEvent("beforeinput", { bubbles: true, cancelable: true, inputType: "insertText", data: textToFill }));
            editor.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: textToFill }));
            fullText = (editor.innerText || editor.textContent || "").trim();
          }

          return JSON.stringify({
            ok: fullText.length > 0,
            textLength: fullText.length,
            error: fullText.length ? "" : "Ô soạn thảo vẫn trống sau khi điền"
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_FILL_TEXT Error: " + err.message });
        }
      }

      case "YOUTUBE_UPLOAD_IMAGES": {
        try {
          const box = document.querySelector("ytd-commentbox#commentbox");
          const fileInput = box?.querySelector('input[type="file"][name="Filedata"]') ||
                            document.querySelector('ytd-backstage-multi-image-select-renderer input[name="Filedata"]');
          if (!fileInput) {
            return JSON.stringify({ ok: false, error: "Không thấy ô chọn ảnh Community post" });
          }

          if (actionObj.reset || !window.__ytImageTransfer) {
            window.__ytImageTransfer = new DataTransfer();
          }

          const b64ToBlob = (b64String) => {
            const parts = String(b64String).split(";base64,");
            const contentType = (parts[0] && parts[0].split(":")[1]) || "image/jpeg";
            const raw = atob(parts[1] || parts[0]);
            const bytes = new Uint8Array(raw.length);
            for (let i = 0; i < raw.length; i++) bytes[i] = raw.charCodeAt(i);
            return new Blob([bytes], { type: contentType });
          };

          const list = Array.isArray(actionObj.imagesBase64) ? actionObj.imagesBase64 : [];
          let added = 0;
          let imageError = "";
          for (let i = 0; i < list.length; i++) {
            try {
              const blob = b64ToBlob(list[i]);
              const ext = blob.type && blob.type.includes("png") ? "png" : "jpg";
              const name = `youtube_post_${window.__ytImageTransfer.files.length + 1}.${ext}`;
              window.__ytImageTransfer.items.add(new File([blob], name, { type: blob.type || "image/jpeg" }));
              added++;
            } catch (err) {
              imageError = err.message;
            }
          }
          if (!added && !window.__ytImageTransfer.files.length) {
            return JSON.stringify({ ok: false, error: imageError || "Không có ảnh để gắn" });
          }

          const select = box?.querySelector("#image-select") || document.querySelector("#image-select");
          const selectHidden = !select || select.hidden || select.hasAttribute("hidden");
          if (selectHidden) {
            const imageButton = box?.querySelector('#image-button button') ||
                                document.querySelector('#image-button button[aria-label="Add an image"]') ||
                                document.querySelector('#image-button button');
            if (imageButton) {
              const origClick = HTMLInputElement.prototype.click;
              HTMLInputElement.prototype.click = function (...args) {
                if (this && this.type === "file") return;
                return origClick.apply(this, args);
              };
              try { pressElement(imageButton); } finally { HTMLInputElement.prototype.click = origClick; }
              for (let i = 0; i < 10; i++) {
                const stillHidden = !select || select.hidden || select.hasAttribute("hidden");
                if (!stillHidden) break;
                await new Promise((r) => setTimeout(r, 200));
              }
            }
            if (select) {
              select.hidden = false;
              select.removeAttribute("hidden");
            }
          }

          const files = window.__ytImageTransfer.files;
          try { fileInput.value = ""; } catch (e) {}
          fileInput.files = files;
          fileInput.dispatchEvent(new Event("input", { bubbles: true }));
          fileInput.dispatchEvent(new Event("change", { bubbles: true }));

          const dropzone = box?.querySelector("#dropzone") || document.querySelector("#dropzone");
          if (dropzone) {
            try {
              const drag = new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: window.__ytImageTransfer });
              dropzone.dispatchEvent(new DragEvent("dragenter", { bubbles: true, cancelable: true, dataTransfer: window.__ytImageTransfer }));
              dropzone.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: window.__ytImageTransfer }));
              dropzone.dispatchEvent(drag);
            } catch (e) {}
          }

          let previewCount = countYouTubePreviews();
          if (!previewCount) {
            const renderer = box?.querySelector("ytd-backstage-multi-image-select-renderer") ||
                             document.querySelector("ytd-backstage-multi-image-select-renderer");
            const proto = renderer ? Object.getPrototypeOf(renderer) : null;
            if (proto) {
              const fakeEvent = { target: fileInput, currentTarget: fileInput, dataTransfer: window.__ytImageTransfer, preventDefault() {}, stopPropagation() {} };
              for (const name of Object.getOwnPropertyNames(proto)) {
                if (previewCount) break;
                if (name === "constructor") continue;
                const fn = renderer[name];
                if (typeof fn !== "function") continue;
                let src = "";
                try { src = Function.prototype.toString.call(fn); } catch (e) { continue; }
                if (!/files|FileList|dataTransfer/.test(src) || src.length > 6000) continue;
                try { fn.call(renderer, fakeEvent); } catch (e) {
                  try { fn.call(renderer, files); } catch (e2) {}
                }
                previewCount = countYouTubePreviews();
              }
            }
          }

          for (let i = 0; i < 16 && previewCount < files.length; i++) {
            await new Promise((r) => setTimeout(r, 500));
            previewCount = countYouTubePreviews();
          }

          const rejectText = (box?.querySelector("#error-message")?.innerText || document.querySelector("#error-message")?.innerText || "").trim();
          return JSON.stringify({
            ok: true,
            imageAttached: previewCount > 0,
            imagesCount: files.length,
            previewCount,
            added,
            imageError: previewCount ? imageError : (rejectText || imageError || "YouTube chưa hiện ảnh xem trước")
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_UPLOAD_IMAGES Error: " + err.message });
        }
      }

      case "YOUTUBE_CHECK_BUTTON_ENABLED": {
        try {
          const { editor, button } = findYouTubeComposer();
          if (!button) {
            return JSON.stringify({ ok: true, canPost: false, reason: "Nút Post chưa xuất hiện" });
          }
          const ariaDisabled = button.getAttribute("aria-disabled") === "true" || button.disabled;
          const textLen = editor ? (editor.innerText || editor.textContent || "").trim().length : 0;
          const uploading = !!document.querySelector("ytd-backstage-multi-image-select-renderer [role='progressbar'], #image-select [role='progressbar']");
          const staged = window.__ytImageTransfer?.files?.length || 0;
          const previewCount = countYouTubePreviews();
          const imagesMissing = staged > 0 && previewCount === 0;
          return JSON.stringify({
            ok: true,
            canPost: !ariaDisabled && !uploading && textLen > 0 && !imagesMissing,
            isDisabled: ariaDisabled,
            uploading,
            previewCount,
            staged,
            currentTextLength: textLen,
            reason: imagesMissing ? "Ảnh chưa xuất hiện trong bài" : (uploading ? "Ảnh đang tải" : (ariaDisabled ? "Nút Post đang disabled" : ""))
          });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_CHECK_BUTTON_ENABLED Error: " + err.message });
        }
      }

      case "YOUTUBE_PUBLISH": {
        try {
          const { button } = findYouTubeComposer();
          if (!button) return JSON.stringify({ ok: false, error: "Không tìm thấy nút Post" });
          if (button.disabled || button.getAttribute("aria-disabled") === "true") {
            return JSON.stringify({ ok: false, error: "Nút Post đang bị khóa" });
          }
          pressElement(button);
          return JSON.stringify({ ok: true, status: "CLICKED" });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_PUBLISH Error: " + err.message });
        }
      }

      case "YOUTUBE_CHECK_POST_SUCCESS": {
        try {
          const { editor } = findYouTubeComposer();
          const editorText = editor ? (editor.innerText || editor.textContent || "").trim() : "";
          const toast = document.querySelector("yt-notification-action-renderer, tp-yt-paper-toast, #toast");
          const toastText = toast ? (toast.innerText || "").toLowerCase() : "";
          const toastOk = /post|published|đã đăng|shared/.test(toastText);
          const snippet = String(actionObj.snippet || "").trim().toLowerCase();
          const firstThread = document.querySelector("ytd-backstage-post-thread-renderer");
          const threadText = firstThread ? (firstThread.innerText || "").toLowerCase() : "";
          const threadMatch = snippet.length > 8 && threadText.includes(snippet.slice(0, 24).toLowerCase());
          const composerClosed = !editor || editorText.length === 0;
          if (toastOk || threadMatch || composerClosed) {
            const link = firstThread?.querySelector('a[href*="/post/"]');
            const postUrl = link ? link.href : "https://www.youtube.com/@sojau_com/posts";
            return JSON.stringify({ ok: true, status: "SUCCESS", postUrl, toastOk, threadMatch, composerClosed });
          }
          return JSON.stringify({ ok: true, status: "WAITING", editorTextLength: editorText.length, toastText: toastText.slice(0, 80) });
        } catch (err) {
          return JSON.stringify({ ok: false, error: "YOUTUBE_CHECK_POST_SUCCESS Error: " + err.message });
        }
      }

      case "GFORM_FILL": {
        const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
        const fold = (value) => String(value || "")
          .normalize("NFD")
          .replace(/[\u0300-\u036f]/g, "")
          .replace(/\s+/g, " ")
          .trim()
          .toLowerCase();

        const setText = (input, text) => {
          input.focus();
          input.click();
          const proto = input instanceof HTMLTextAreaElement
            ? window.HTMLTextAreaElement.prototype
            : window.HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
          if (setter) setter.call(input, text);
          else input.value = text;
          input.dispatchEvent(new InputEvent("input", {
            bubbles: true,
            cancelable: true,
            data: text,
            inputType: "insertText",
          }));
          input.dispatchEvent(new Event("change", { bubbles: true }));
          input.blur();
        };

        const jobs = [
          { aliases: ["nghe si", "artist"], value: actionObj.artist, type: "text" },
          { aliases: ["fansite", "fanpage", "fan site"], value: actionObj.fansite, type: "text" },
          { aliases: ["mail lien he", "email lien he", "mail lien lac", "email"], value: actionObj.contactMail, type: "text" },
          { aliases: ["hang muc"], value: actionObj.category, type: "radio" },
        ].concat(Array.isArray(actionObj.fields) ? actionObj.fields : [])
          .filter((job) => job && String(job.value || "").trim());

        const blocks = [...document.querySelectorAll('[role="listitem"]')];
        const used = new Set();
        const filled = [];

        const questionMatches = (question, job) => {
          const aliases = job.aliases || [job.label];
          return aliases.some((alias) => {
            const tokens = fold(alias).split(" ").filter((token) => token.length > 1);
            return tokens.length > 0 && tokens.every((token) => question.includes(token));
          });
        };

        for (const job of jobs) {
          const block = blocks.find((item) => {
            if (used.has(item)) return false;
            return questionMatches(fold(item.querySelector(".M7eMe")?.textContent), job);
          });
          if (!block) {
            filled.push({ label: (job.aliases || [job.label]).join(" / "), ok: false, error: "Không thấy câu hỏi" });
            continue;
          }
          used.add(block);

          if ((job.type || "text") === "radio") {
            const choice = fold(job.value);
            const radio = [...block.querySelectorAll('[role="radio"]')].find((el) => {
              const current = fold(el.getAttribute("data-value") || el.getAttribute("aria-label") || el.textContent);
              return current === choice || current.includes(choice) || choice.includes(current);
            });
            if (!radio) {
              filled.push({ label: job.label, ok: false, error: "Không thấy lựa chọn " + job.value });
              continue;
            }
            (radio.closest("label") || radio).click();
            filled.push({ label: job.label, ok: true, value: job.value });
          } else {
            const input = block.querySelector("input.whsOnd, textarea, input[type='text'], input[type='email']");
            if (!input) {
              filled.push({ label: job.label, ok: false, error: "Không thấy ô nhập" });
              continue;
            }
            setText(input, String(job.value));
            const params = block.querySelector("[data-params]")?.getAttribute("data-params") || "";
            const entryMatch = params.match(/\[\[(\d+),/);
            if (entryMatch) {
              const hidden = document.querySelector(`input[type="hidden"][name="entry.${entryMatch[1]}"]`);
              if (hidden) hidden.value = String(job.value);
            }
            filled.push({ label: job.label, ok: input.value === String(job.value), value: job.value });
          }
          await sleep(120);
        }

        if (actionObj.saveAccountEmail) {
          const box = [...document.querySelectorAll('[role="checkbox"]')].find((el) =>
            fold(el.getAttribute("aria-label")).includes("email")
          );
          if (box && box.getAttribute("aria-checked") !== "true") {
            (box.closest("label") || box).click();
          }
        }

        let submitted = false;
        if (actionObj.submit) {
          await sleep(250);
          const sendBtn = [...document.querySelectorAll('[role="button"]')].find((el) => {
            const name = fold(el.getAttribute("aria-label") || el.innerText);
            return name === "gui" || name === "submit";
          });
          if (!sendBtn) {
            filled.push({ label: "submit", ok: false, error: "Không thấy nút Gửi" });
          } else {
            sendBtn.click();
            submitted = true;
          }
        }

        const ok = filled.length > 0 && filled.every((item) => item.ok);
        return JSON.stringify({ ok, submitted, filled });
      }

      default:
        return JSON.stringify({ ok: false, error: 'Unknown action: ' + actionObj.action });
    }
  } catch (err) {
    return JSON.stringify({ ok: false, error: 'ExecuteNativeAction Error: ' + err.message });
  }
}

function connect(profile) {
  currentProfile = profile;
  if (sock?.readyState === WebSocket.OPEN || sock?.readyState === WebSocket.CONNECTING) {
    return;
  }

  try {
    console.log(`[BG] Attempting to connect to WebSocket...`);
    sock = new WebSocket("wss://socket.owlflow.io");

    const connectionTimeout = setTimeout(() => {
      if (sock && sock.readyState === WebSocket.CONNECTING) {
        console.error(`[BG] Connection timeout for profile ${profile}`);
        sock.close();
      }
    }, 2000);

    sock.onopen = () => {
      clearTimeout(connectionTimeout);
      console.log(`[BG] Connected: ${profile}`);
      reconnectInterval = 1000;
      startHeartbeat();

      try {
        sock.send(JSON.stringify({ action: "CONNECTED", data: { profile } }));
        console.log(`[BG] CONNECTED message sent`);
      } catch (sendError) {
        console.error(`[BG] Error sending CONNECTED message:`, sendError);
      }

      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
    };

    sock.onmessage = function (event) {
      console.log("Background>_ INCOME control data: " + event.data);
      let data = {};
      try {
        data = JSON.parse(event.data);
      } catch (e) {
        console.log(`Background>_ Error when parse income msg socket data ${e.toString()}`);
        return;
      }

      try {
        if (data.profile == profile) {
          if (data.tab != undefined && data.tab.toUpperCase() === "CMD") {
            console.log("Background>_ Processing CMD command:", data.cmd);
            let resultFromEval = "";
            switch (data.cmd.toUpperCase()) {
              case "CLOSETAB":
                chrome.tabs.query({ currentWindow: true }, function (tabs) {
                  if (tabs.length <= 1) {
                    resultFromEval = `FF profile [${profile}]: Only 1 tab left, cannot close more`;
                    if (sock && sock.readyState === WebSocket.OPEN) {
                      sock.send(
                        JSON.stringify({
                          action: "CALLBACK",
                          data: { profile: profile, id: data.id, result: resultFromEval },
                        })
                      );
                    }
                  } else {
                    const tabToClose = tabs[tabs.length - 1];
                    chrome.tabs.remove(tabToClose.id, function () {
                      if (chrome.runtime.lastError) {
                        resultFromEval = `FF profile [${profile}]: Error closing tab - ${chrome.runtime.lastError.message}`;
                      } else {
                        resultFromEval = `FF profile [${profile}]: Latest tab closed successfully`;
                      }

                      if (sock && sock.readyState === WebSocket.OPEN) {
                        sock.send(
                          JSON.stringify({
                            action: "CALLBACK",
                            data: { profile: profile, id: data.id, result: resultFromEval },
                          })
                        );
                      }
                    });
                  }
                });
                return;
              case "CLOSEURLMATCH":
                chrome.tabs.query({}, function (tabs) {
                  const match = String(data.value || "").toLowerCase();
                  const targets = tabs.filter((tab) => tab.url && tab.url.toLowerCase().includes(match));
                  if (!targets.length) {
                    const resultFromEval = `FF profile [${profile}]: No tab matched ${match}`;
                    if (sock && sock.readyState === WebSocket.OPEN) {
                      sock.send(JSON.stringify({ action: "CALLBACK", data: { profile, id: data.id, result: resultFromEval } }));
                    }
                    return;
                  }
                  chrome.tabs.remove(targets.map((tab) => tab.id), function () {
                    const resultFromEval = chrome.runtime.lastError
                      ? `FF profile [${profile}]: Error closing matched tabs - ${chrome.runtime.lastError.message}`
                      : `FF profile [${profile}]: Closed ${targets.length} tab(s) matching ${match}`;
                    if (sock && sock.readyState === WebSocket.OPEN) {
                      sock.send(JSON.stringify({ action: "CALLBACK", data: { profile, id: data.id, result: resultFromEval } }));
                    }
                  });
                });
                return;
              case "CLOSEALLTAB":
                chrome.tabs.query({ currentWindow: true }, function (tabs) {
                  if (tabs.length <= 1) {
                    resultFromEval = `FF profile [${profile}]: Only 1 tab left, cannot close more`;
                    sock.send(
                      JSON.stringify({
                        action: "CALLBACK",
                        data: { profile: profile, id: data.id, result: resultFromEval },
                      })
                    );
                  } else {
                    const tabsToClose = tabs.slice(1);
                    const tabIdsToClose = tabsToClose.map((tab) => tab.id);
                    chrome.tabs.remove(tabIdsToClose, function () {
                      if (chrome.runtime.lastError) {
                        resultFromEval = `FF profile [${profile}]: Error closing tabs - ${chrome.runtime.lastError.message}`;
                      } else {
                        resultFromEval = `FF profile [${profile}]: Closed ${tabsToClose.length} tabs, kept 1 tab`;
                      }

                      sock.send(
                        JSON.stringify({
                          action: "CALLBACK",
                          data: { profile: profile, id: data.id, result: resultFromEval },
                        })
                      );
                    });
                  }
                });
                return;
              case "OPENURL":
                chrome.windows.getAll({}, function (wins) {
                  if (!wins || wins.length === 0) {
                    chrome.windows.create({ url: data.value, focused: true }, function (win) {
                      resultFromEval = `Url ${data.value} is opened in new window on FF profile [${profile}]`;
                      if (sock && sock.readyState === WebSocket.OPEN) {
                        sock.send(JSON.stringify({ action: "CALLBACK", data: { profile, id: data.id, result: resultFromEval } }));
                      }
                    });
                    return;
                  }

                  chrome.tabs.create({ url: data.value, active: true }, function (tab) {
                    resultFromEval = `Url ${data.value} is opened on FF profile [${profile}]`;
                    if (sock && sock.readyState === WebSocket.OPEN) {
                      sock.send(JSON.stringify({ action: "CALLBACK", data: { profile, id: data.id, result: resultFromEval } }));
                    }
                  });
                });
                return;
              case "MAXIMUM":
                chrome.windows.getCurrent(null, (windows) => {
                  chrome.windows.update(windows.id, { state: "maximized" }, function (windowUpdated) {
                    if (chrome.runtime.lastError) {
                      resultFromEval = `FF profile [${profile}]: Error maximizing window - ${chrome.runtime.lastError.message}`;
                    } else {
                      resultFromEval = `FF profile [${profile}] is maximum state now`;
                    }

                    sock.send(
                      JSON.stringify({
                        action: "CALLBACK",
                        data: { profile: profile, id: data.id, result: resultFromEval },
                      })
                    );
                  });
                });
                return;
              case "LIST_TABS":
                chrome.tabs.query({}, function (tabs) {
                  const info = tabs.map(t => ({ id: t.id, active: t.active, url: t.url, title: t.title }));
                  if (sock && sock.readyState === WebSocket.OPEN) {
                    sock.send(
                      JSON.stringify({
                        action: "CALLBACK",
                        data: { profile: profile, id: data.id, result: JSON.stringify(info) },
                      })
                    );
                  }
                });
                return;
              case "X_CLEANUP_TABS":
                chrome.tabs.query({}, function (tabs) {
                  const xTabs = tabs.filter(t => t.url && t.url.toLowerCase().includes('x.com'));
                  if (xTabs.length > 0) {
                    const idsToClose = xTabs.map(t => t.id);
                    chrome.tabs.remove(idsToClose, () => {
                      if (sock && sock.readyState === WebSocket.OPEN) {
                        sock.send(
                          JSON.stringify({
                            action: "CALLBACK",
                            data: { profile: profile, id: data.id, result: `Closed ${idsToClose.length} x tabs` },
                          })
                        );
                      }
                    });
                  } else {
                    if (sock && sock.readyState === WebSocket.OPEN) {
                      sock.send(
                        JSON.stringify({
                          action: "CALLBACK",
                          data: { profile: profile, id: data.id, result: "No x tabs to close" },
                        })
                      );
                    }
                  }
                });
                return;
              case "RELOAD":
                resultFromEval = `Addon profile [${profile}] is reloading now...`;
                if (sock && sock.readyState === WebSocket.OPEN) {
                  sock.send(
                    JSON.stringify({
                      action: "CALLBACK",
                      data: { profile: profile, id: data.id, result: resultFromEval },
                    })
                  );
                }
                setTimeout(() => {
                  try { chrome.runtime.reload(); } catch (e) {}
                }, 200);
                return;
              default:
                resultFromEval = `FF profile [${profile}]: Can't know cmd [${data.cmd.toUpperCase()}]`;
                sock.send(
                  JSON.stringify({
                    action: "CALLBACK",
                    data: { profile: profile, id: data.id, result: resultFromEval },
                  })
                );
            }
          } else {
            findTargetTab(data.href, function (targetTab) {
              if (!targetTab) {
                sock.send(
                  JSON.stringify({
                    action: "CALLBACK",
                    data: { profile: profile, id: data.id, result: "No matching target tab found" },
                  })
                );
                return;
              }

              const hrefHint = `${targetTab.url || ""} ${data.href || ""}`.toLowerCase();
              const useMainWorld = hrefHint.includes('instagram.com') || hrefHint.includes('youtube.com') || hrefHint.includes('docs.google.com/forms');

              chrome.scripting.executeScript({
                target: { tabId: targetTab.id },
                world: useMainWorld ? "MAIN" : "ISOLATED",
                func: executeNativeActionInTab,
                args: [data.code]
              }, (results) => {
                let result = "No response from executeScript";
                if (results && results[0] && results[0].result !== undefined) {
                  result = results[0].result;
                } else if (chrome.runtime.lastError) {
                  result = "Error: " + chrome.runtime.lastError.message;
                }

                console.log("Background>_ executeScript result:", result);
                sock.send(
                  JSON.stringify({
                    action: "CALLBACK",
                    data: { profile: profile, id: data.id, result: result },
                  })
                );
              });
            });
          }
        }
      } catch (err) {
        console.log(`Background>_ Error in message processing:`, err);
        sock.send(
          JSON.stringify({
            action: "CALLBACK",
            data: { profile: profile, id: data.id, result: "Error occur when process control: " + err.toString() },
          })
        );
      }
    };

    sock.onclose = (e) => {
      stopHeartbeat();
      scheduleReconnect(profile);
    };

    sock.onerror = (err) => {};
  } catch (err) {
    scheduleReconnect(profile);
  }
}

chrome.runtime.onMessage.addListener((req, sender, sendResponse) => {
  if (req.msg === "setProfile") {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    if (sock) {
      sock.onclose = () => {};
      sock.close();
      sock = null;
    }
    db("set", { profile: req.data }, () => {
      load();
      sendResponse({ success: true, profile: req.data });
    });
    return true;
  }

  if (req.msg === "reconnect") {
    load();
    sendResponse({ success: true });
    return true;
  }

  if (req.msg === "fillGoogleForm") {
    openFormTab(req.preset || {})
      .then((tabId) => fillFormWhenReady(tabId, req.preset || {}))
      .then((result) => sendResponse(result))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));
    return true;
  }
});

/**
 * Lấy id form public từ link viewform.
 * @param {string} url Link form.
 * @returns {string}
 */
function googleFormId(url) {
  const match = String(url || "").match(/\/forms\/d\/e\/([^/?#]+)/);
  return match ? match[1] : "";
}

/**
 * Chờ tab load xong.
 * @param {number} tabId Id tab.
 * @returns {Promise<void>}
 */
function waitForTabComplete(tabId) {
  return new Promise((resolve) => {
    chrome.tabs.get(tabId, (tab) => {
      if (tab && tab.status === "complete") {
        resolve();
        return;
      }
      const onUpdated = (id, info) => {
        if (id === tabId && info.status === "complete") {
          chrome.tabs.onUpdated.removeListener(onUpdated);
          resolve();
        }
      };
      chrome.tabs.onUpdated.addListener(onUpdated);
    });
  });
}

/**
 * Dùng tab form đang có, hoặc mở link mới.
 * @param {{ formUrl?: string }} preset Nội dung và link form.
 * @returns {Promise<number>}
 */
function openFormTab(preset) {
  const formUrl = String(preset.formUrl || "").trim();
  return new Promise((resolve, reject) => {
    chrome.tabs.query({}, (tabs) => {
      const formId = googleFormId(formUrl);
      const existing = (tabs || []).find((tab) => {
        const url = String(tab.url || "");
        if (formId) return url.includes(formId);
        return url.includes("docs.google.com/forms");
      });

      if (!formUrl) {
        const active = (tabs || []).find((tab) => tab.active && String(tab.url || "").includes("docs.google.com/forms"));
        if (!active) {
          reject(new Error("Dán link form, hoặc mở form ở tab đang xem"));
          return;
        }
        resolve(active.id);
        return;
      }

      if (!formUrl.includes("docs.google.com/forms")) {
        reject(new Error("Link phải là Google Form"));
        return;
      }

      if (existing && existing.id) {
        chrome.tabs.update(existing.id, { active: true }, () => resolve(existing.id));
        return;
      }

      chrome.tabs.create({ url: formUrl, active: true }, (tab) => {
        if (!tab || !tab.id) {
          reject(new Error("Không mở được tab form"));
          return;
        }
        resolve(tab.id);
      });
    });
  });
}

/**
 * Chờ form render rồi điền, thử lại vài lần vì trang load chậm.
 * @param {number} tabId Id tab form.
 * @param {object} preset Nội dung cần điền.
 * @returns {Promise<object>}
 */
async function fillFormWhenReady(tabId, preset) {
  await waitForTabComplete(tabId);
  let last = { ok: false, error: "Form chưa sẵn sàng" };
  for (let attempt = 0; attempt < 8; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, attempt === 0 ? 800 : 700));
    const results = await chrome.scripting.executeScript({
      target: { tabId },
      world: "MAIN",
      func: executeNativeActionInTab,
      args: [JSON.stringify({ action: "GFORM_FILL", ...preset })],
    });
    const raw = results && results[0] ? results[0].result : "";
    try {
      last = JSON.parse(raw);
    } catch (error) {
      last = { ok: false, error: String(raw || error.message) };
    }
    if (last.ok) return last;
    const missingQuestion = Array.isArray(last.filled) && last.filled.some((item) => item.error === "Không thấy câu hỏi");
    if (Array.isArray(last.filled) && last.filled.length > 0 && !missingQuestion) return last;
  }
  return last;
}

chrome.runtime.onStartup.addListener(() => {
  load();
});

let heartbeatInterval = null;

function startHeartbeat() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
  }

  heartbeatInterval = setInterval(() => {
    if (sock && sock.readyState === WebSocket.OPEN) {
      try {
        sock.send(JSON.stringify({ action: "PING", data: { timestamp: Date.now() }, profile: currentProfile }));
      } catch (e) {
        if (sock) {
          sock.close();
        }
      }
    }
  }, 25000);
}

function stopHeartbeat() {
  if (heartbeatInterval) {
    clearInterval(heartbeatInterval);
    heartbeatInterval = null;
  }
}

chrome.runtime.onInstalled.addListener(() => {
  load();
  chrome.alarms.create("keepAlive", {
    delayInMinutes: 1,
    periodInMinutes: 1,
  });
});

load();
