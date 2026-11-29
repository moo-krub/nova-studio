(function () {
    'use strict';

    const PLUGIN_ID = 'short_drama_flow';
    const HOST_ID = 'nova-short-drama-host';

    // Never run on Google auth or non-http pages
    const host = (window.location && window.location.hostname ? window.location.hostname : '').toLowerCase();
    if (!/^https?:$/i.test(window.location.protocol) || host === 'accounts.google.com') {
        return;
    }

    // Cleanup any previous instance on re-injection
    window.__novaPluginCleanups = window.__novaPluginCleanups || {};
    if (typeof window.__novaPluginCleanups[PLUGIN_ID] === 'function') {
        try { window.__novaPluginCleanups[PLUGIN_ID](); } catch (e) {}
    }

    function emit(eventType, payload) {
        if (typeof window.__novaPluginEmit === 'function') {
            window.__novaPluginEmit(PLUGIN_ID, eventType, payload || {});
        }
    }

    function getInitialConfig() {
        const cfgs = window.__novaPluginConfigs || {};
        return Object.assign({
            projectName: 'ShortDrama_01',
            selectors: {
                prompt: '',
                generate: '',
                video: ''
            },
            scenes: []
        }, cfgs[PLUGIN_ID] || {});
    }

    let config = getInitialConfig();

    const state = {
        phase: 'IDLE', // IDLE | FILLING | GENERATING | WAITING_VIDEO | DOWNLOADING | PAUSED | COMPLETED | ERROR
        paused: false,
        pickingRole: null,
        scenes: Array.isArray(config.scenes) ? config.scenes.slice() : [],
        currentIndex: 0,
        knownVideoSrcs: new Set(),
        pollTimer: null,
        stepTimer: null,
        observer: null,
        destroyed: false
    };

    // Snapshot existing videos so we only capture newly generated ones
    function snapshotExistingVideos() {
        state.knownVideoSrcs.clear();
        document.querySelectorAll('video').forEach(v => {
            const s = v.currentSrc || v.src || '';
            if (s) state.knownVideoSrcs.add(s);
            v.querySelectorAll('source').forEach(srcEl => {
                if (srcEl.src) state.knownVideoSrcs.add(srcEl.src);
            });
        });
    }

    // --- Shadow DOM Floating Pill UI ---
    const hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    hostEl.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483646;font-family:system-ui,-apple-system,Segoe UI,sans-serif;';
    const shadow = hostEl.attachShadow({ mode: 'open' });

    shadow.innerHTML = `
        <style>
            :host { all: initial; }
            .pill {
                display: flex;
                flex-direction: column;
                gap: 8px;
                min-width: 260px;
                max-width: 320px;
                padding: 10px 12px;
                border-radius: 14px;
                background: rgba(15, 23, 42, 0.92);
                backdrop-filter: blur(12px);
                color: #f8fafc;
                border: 1px solid rgba(148, 163, 184, 0.28);
                box-shadow: 0 12px 32px rgba(0, 0, 0, 0.45);
                font-family: system-ui, -apple-system, 'Segoe UI', sans-serif;
                font-size: 12px;
                user-select: none;
            }
            .hdr {
                display: flex;
                align-items: center;
                justify-content: space-between;
                gap: 8px;
                cursor: move;
            }
            .title {
                font-weight: 700;
                font-size: 12px;
                display: flex;
                align-items: center;
                gap: 6px;
                color: #e2e8f0;
            }
            .dot {
                width: 8px;
                height: 8px;
                border-radius: 999px;
                background: #34d399;
                box-shadow: 0 0 8px #34d399;
            }
            .dot.busy { background: #fbbf24; box-shadow: 0 0 8px #fbbf24; }
            .dot.paused { background: #60a5fa; box-shadow: 0 0 8px #60a5fa; }
            .dot.err { background: #f87171; box-shadow: 0 0 8px #f87171; }
            .status {
                font-size: 11px;
                color: #cbd5e1;
                line-height: 1.35;
                word-break: break-word;
            }
            .row {
                display: flex;
                align-items: center;
                gap: 6px;
                flex-wrap: wrap;
            }
            button {
                border: 1px solid rgba(148, 163, 184, 0.25);
                background: rgba(30, 41, 59, 0.9);
                color: #f1f5f9;
                border-radius: 8px;
                padding: 5px 9px;
                font-size: 11px;
                font-weight: 600;
                cursor: pointer;
                transition: background 0.15s ease, transform 0.1s ease;
            }
            button:hover { background: rgba(51, 65, 85, 0.95); }
            button:active { transform: scale(0.97); }
            button.primary { background: #2563eb; border-color: #3b82f6; }
            button.primary:hover { background: #1d4ed8; }
            button.danger { background: #991b1b; border-color: #ef4444; }
            button.danger:hover { background: #7f1d1d; }
        </style>
        <div class="pill" id="pill">
            <div class="hdr" id="dragHdr">
                <span class="title"><span class="dot" id="dot"></span> 🎬 Short Drama Flow</span>
                <span id="counter" style="font-size:11px;color:#94a3b8;font-weight:600;">0/0</span>
            </div>
            <div class="status" id="statusText">พร้อมทำงานบน Google Flow</div>
            <div class="row">
                <button class="primary" id="btnStart">▶ Start</button>
                <button id="btnPause">⏸ Pause</button>
                <button id="btnSkip">⏭ Skip</button>
                <button class="danger" id="btnStop">⏹ Stop</button>
                <button id="btnPick" title="คลิกเพื่อเลือกปุ่ม/ช่องบนหน้าเว็บ">🎯 Pick</button>
            </div>
        </div>
    `;

    function mountUi() {
        if (state.destroyed) return;
        const parent = document.body || document.documentElement;
        if (parent && !document.getElementById(HOST_ID)) {
            parent.appendChild(hostEl);
        }
    }
    mountUi();

    // Drag support for pill
    (function enableDrag() {
        const hdr = shadow.getElementById('dragHdr');
        let dragging = false, startX = 0, startY = 0, origRight = 18, origBottom = 18;
        hdr.addEventListener('mousedown', (e) => {
            dragging = true;
            startX = e.clientX;
            startY = e.clientY;
            origRight = parseInt(hostEl.style.right || '18', 10) || 18;
            origBottom = parseInt(hostEl.style.bottom || '18', 10) || 18;
            e.preventDefault();
        });
        window.addEventListener('mousemove', (e) => {
            if (!dragging) return;
            const dx = e.clientX - startX;
            const dy = e.clientY - startY;
            hostEl.style.right = Math.max(8, origRight - dx) + 'px';
            hostEl.style.bottom = Math.max(8, origBottom - dy) + 'px';
        });
        window.addEventListener('mouseup', () => { dragging = false; });
    })();

    function updateUi(msg) {
        const dot = shadow.getElementById('dot');
        const counter = shadow.getElementById('counter');
        const statusEl = shadow.getElementById('statusText');
        const btnPause = shadow.getElementById('btnPause');
        const total = state.scenes.length;
        const cur = total > 0 ? Math.min(state.currentIndex + 1, total) : 0;
        if (counter) counter.textContent = `${cur}/${total}`;
        if (statusEl && msg) statusEl.textContent = msg;
        if (btnPause) btnPause.textContent = state.paused ? '▶ Resume' : '⏸ Pause';
        if (dot) {
            dot.className = 'dot' + (
                state.phase === 'ERROR' ? ' err' :
                state.paused ? ' paused' :
                (state.phase !== 'IDLE' && state.phase !== 'COMPLETED') ? ' busy' : ''
            );
        }
    }

    // --- DOM Helpers & React/Angular-safe Input Setter ---
    function isVisible(el) {
        if (!el) return false;
        const style = window.getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') return false;
        const r = el.getBoundingClientRect();
        return r.width > 4 && r.height > 4;
    }

    function findPromptInput() {
        const custom = config.selectors && config.selectors.prompt;
        if (custom) {
            const el = document.querySelector(custom);
            if (el) return el;
        }
        const candidates = [
            ...document.querySelectorAll('textarea'),
            ...document.querySelectorAll('[contenteditable="true"][role="textbox"]'),
            ...document.querySelectorAll('[contenteditable="true"]'),
            ...document.querySelectorAll('input[type="text"]')
        ];
        return candidates.find(el => isVisible(el) && !el.closest('#' + HOST_ID)) || null;
    }

    function findGenerateButton() {
        const custom = config.selectors && config.selectors.generate;
        if (custom) {
            const el = document.querySelector(custom);
            if (el) return el;
        }
        const keywords = ['generate', 'create', 'submit', 'run', 'สร้าง', 'ทำวิดีโอ', 'arrow_forward', 'send'];
        const buttons = [...document.querySelectorAll('button, [role="button"]')].filter(el => isVisible(el) && !el.closest('#' + HOST_ID));
        for (const btn of buttons) {
            if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
            const txt = ((btn.innerText || '') + ' ' + (btn.getAttribute('aria-label') || '') + ' ' + (btn.title || '')).toLowerCase();
            if (keywords.some(k => txt.includes(k))) {
                return btn;
            }
        }
        return null;
    }

    function setPromptText(el, text) {
        if (!el) return false;
        el.focus();
        if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
            const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) setter.call(el, text);
            else el.value = text;
            el.dispatchEvent(new Event('input', { bubbles: true }));
            el.dispatchEvent(new Event('change', { bubbles: true }));
            return true;
        }
        if (el.isContentEditable) {
            try {
                document.execCommand('selectAll', false, null);
                if (document.execCommand('insertText', false, text) && (el.textContent || '').trim() === text.trim()) {
                    return true;
                }
            } catch (_) {}
            el.textContent = text;
            el.dispatchEvent(new InputEvent('input', { bubbles: true, data: text, inputType: 'insertText' }));
            return true;
        }
        return false;
    }

    function findNewVideoUrl() {
        const custom = config.selectors && config.selectors.video;
        const videos = custom ? [...document.querySelectorAll(custom)] : [...document.querySelectorAll('video')];
        for (const v of videos) {
            if (v.closest('#' + HOST_ID)) continue;
            const candidates = [v.currentSrc, v.src];
            v.querySelectorAll('source').forEach(s => candidates.push(s.src));
            for (const src of candidates) {
                if (src && !state.knownVideoSrcs.has(src) && (src.startsWith('https://') || src.startsWith('http://') || src.startsWith('blob:'))) {
                    return { url: src, el: v };
                }
            }
        }
        return null;
    }

    // --- Selector Picker Mode ---
    let pickHoverEl = null;
    let pickPrevOutline = '';
    function computeCssSelector(el) {
        if (!el || el.nodeType !== 1) return '';
        if (el.id) return '#' + CSS.escape(el.id);
        const parts = [];
        let cur = el;
        while (cur && cur.nodeType === 1 && parts.length < 4) {
            let sel = cur.tagName.toLowerCase();
            if (cur.getAttribute('aria-label')) {
                sel += `[aria-label="${cur.getAttribute('aria-label').replace(/"/g, '\\"')}"]`;
                parts.unshift(sel);
                break;
            }
            if (cur.className && typeof cur.className === 'string') {
                const cls = cur.className.trim().split(/\s+/).filter(c => c && !c.includes(':')).slice(0, 2);
                if (cls.length) sel += '.' + cls.map(c => CSS.escape(c)).join('.');
            }
            parts.unshift(sel);
            cur = cur.parentElement;
        }
        return parts.join(' > ');
    }

    function onPickMove(e) {
        if (!state.pickingRole) return;
        const target = e.target;
        if (!target || target.closest('#' + HOST_ID)) return;
        if (pickHoverEl && pickHoverEl !== target) {
            pickHoverEl.style.outline = pickPrevOutline;
        }
        pickHoverEl = target;
        pickPrevOutline = target.style.outline;
        target.style.outline = '2px solid #3b82f6';
    }

    function onPickClick(e) {
        if (!state.pickingRole) return;
        let target = e.target;
        if (target && target.closest('#' + HOST_ID)) return;
        e.preventDefault();
        e.stopPropagation();
        const role = state.pickingRole;
        if (role === 'generate') {
            target = target.closest('button, [role="button"]') || target;
        } else if (role === 'prompt') {
            target = target.closest('textarea, input, [contenteditable="true"]') || target;
        }
        stopPickMode();
        const selector = computeCssSelector(target);
        config.selectors = config.selectors || {};
        config.selectors[role] = selector;
        emit('selector_picked', { role, selector });
        updateUi(`✅ บันทึก Selector (${role}): ${selector}`);
    }

    function onPickKey(e) {
        if (e.key === 'Escape' && state.pickingRole) {
            e.preventDefault();
            stopPickMode();
            updateUi('ยกเลิกการเลือก Selector');
        }
    }

    function startPickMode(role) {
        state.pickingRole = role || 'prompt';
        document.addEventListener('mousemove', onPickMove, true);
        document.addEventListener('click', onPickClick, true);
        document.addEventListener('keydown', onPickKey, true);
        updateUi(`🎯 คลิกเลือกองค์ประกอบ "${state.pickingRole}" (กด Esc เพื่อยกเลิก)...`);
    }

    function stopPickMode() {
        state.pickingRole = null;
        if (pickHoverEl) {
            pickHoverEl.style.outline = pickPrevOutline;
            pickHoverEl = null;
        }
        document.removeEventListener('mousemove', onPickMove, true);
        document.removeEventListener('click', onPickClick, true);
        document.removeEventListener('keydown', onPickKey, true);
    }

    // --- Download Handling (https: + blob:) ---
    function handleVideoReady(videoUrl, videoEl, sceneIdx) {
        clearTimers();
        state.knownVideoSrcs.add(videoUrl);
        state.phase = 'DOWNLOADING';
        const sceneNum = String(sceneIdx + 1).padStart(2, '0');
        const filename = `Scene_${sceneNum}.mp4`;
        const projectName = config.projectName || 'ShortDrama_01';

        updateUi(`📥 กำลังบันทึก ${filename}...`);
        emit('scene_status', { index: sceneIdx, status: 'downloading', url: videoUrl });

        if (videoUrl.startsWith('http://') || videoUrl.startsWith('https://')) {
            emit('scene_media_ready', {
                index: sceneIdx,
                url: videoUrl,
                filename,
                projectName
            });
            finishSceneAndAdvance(sceneIdx);
            return;
        }

        if (videoUrl.startsWith('blob:')) {
            fetch(videoUrl)
                .then(r => r.blob())
                .then(blob => {
                    if (state.destroyed || state.phase !== 'DOWNLOADING') return;
                    // Guard against empty or massive blobs over IPC (> 45MB -> fallback <a download>)
                    if (blob.size === 0 || blob.size > 45 * 1024 * 1024) {
                        const a = document.createElement('a');
                        a.href = videoUrl;
                        a.download = filename;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                        emit('scene_status', { index: sceneIdx, status: 'done', note: 'browser_blob_fallback' });
                        finishSceneAndAdvance(sceneIdx);
                        return;
                    }
                    const reader = new FileReader();
                    reader.onloadend = () => {
                        if (state.destroyed || state.phase !== 'DOWNLOADING') return;
                        const res = typeof reader.result === 'string' ? reader.result : '';
                        const comma = res.indexOf(',');
                        const b64 = comma >= 0 ? res.slice(comma + 1) : res;
                        emit('scene_blob_ready', {
                            index: sceneIdx,
                            filename,
                            projectName,
                            data_base64: b64
                        });
                        finishSceneAndAdvance(sceneIdx);
                    };
                    reader.onerror = () => {
                        if (state.destroyed || state.phase !== 'DOWNLOADING') return;
                        emit('scene_status', { index: sceneIdx, status: 'error', error: 'blob_read_failed' });
                        finishSceneAndAdvance(sceneIdx);
                    };
                    reader.readAsDataURL(blob);
                })
                .catch(err => {
                    if (state.destroyed || state.phase !== 'DOWNLOADING') return;
                    // Fallback <a download>
                    try {
                        const a = document.createElement('a');
                        a.href = videoUrl;
                        a.download = filename;
                        document.body.appendChild(a);
                        a.click();
                        a.remove();
                    } catch (_) {}
                    emit('scene_status', { index: sceneIdx, status: 'done', note: 'blob_fallback: ' + String(err) });
                    finishSceneAndAdvance(sceneIdx);
                });
        }
    }

    function clearTimers() {
        if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
        if (state.stepTimer) { clearTimeout(state.stepTimer); state.stepTimer = null; }
    }

    function finishSceneAndAdvance(sceneIdx) {
        clearTimers();
        emit('scene_status', { index: sceneIdx, status: 'done' });
        state.currentIndex = sceneIdx + 1;
        if (state.paused || state.phase === 'IDLE') return;
        state.stepTimer = setTimeout(runCurrentScene, 1500);
    }

    function runCurrentScene() {
        if (state.destroyed || state.paused) return;
        clearTimers();

        if (state.currentIndex >= state.scenes.length) {
            state.phase = 'COMPLETED';
            updateUi(`🎉 เสร็จสิ้นทั้งหมด ${state.scenes.length} ฉาก!`);
            emit('queue_completed', { total: state.scenes.length });
            return;
        }

        const scene = state.scenes[state.currentIndex];
        const promptText = typeof scene === 'string' ? scene : (scene.prompt || '');
        if (!promptText.trim()) {
            state.currentIndex++;
            runCurrentScene();
            return;
        }

        state.phase = 'FILLING';
        updateUi(`✍️ ฉาก ${state.currentIndex + 1}/${state.scenes.length}: กำลังใส่ Prompt...`);
        emit('scene_status', { index: state.currentIndex, status: 'generating' });

        const inputEl = findPromptInput();
        if (!inputEl) {
            state.phase = 'ERROR';
            updateUi('❌ ไม่พบช่องใส่ Prompt (กด 🎯 Pick เพื่อเลือกเอง)');
            emit('queue_error', { index: state.currentIndex, message: 'Prompt input not found' });
            return;
        }

        snapshotExistingVideos();
        setPromptText(inputEl, promptText);

        state.stepTimer = setTimeout(() => {
            if (state.paused || state.destroyed) return;
            state.phase = 'GENERATING';
            const genBtn = findGenerateButton();
            if (!genBtn) {
                state.phase = 'ERROR';
                updateUi('❌ ไม่พบปุ่ม Generate (กด 🎯 Pick เพื่อเลือกปุ่ม)');
                emit('queue_error', { index: state.currentIndex, message: 'Generate button not found' });
                return;
            }
            genBtn.click();
            state.phase = 'WAITING_VIDEO';
            updateUi(`⏳ ฉาก ${state.currentIndex + 1}/${state.scenes.length}: รอ Google Flow สร้างวิดีโอ...`);

            const startedAt = Date.now();
            const maxWaitMs = 5 * 60 * 1000; // 5 minutes per scene
            state.pollTimer = setInterval(() => {
                if (state.paused || state.destroyed) return;
                const found = findNewVideoUrl();
                if (found) {
                    handleVideoReady(found.url, found.el, state.currentIndex);
                    return;
                }
                if (Date.now() - startedAt > maxWaitMs) {
                    clearTimers();
                    emit('scene_status', { index: state.currentIndex, status: 'error', error: 'timeout' });
                    state.currentIndex++;
                    runCurrentScene();
                }
            }, 2000);
        }, 700);
    }

    // --- Commands from Panel / Pill ---
    function handleCommand(cmd, payload) {
        payload = payload || {};
        if (cmd === 'start_queue') {
            if (Array.isArray(payload.scenes) && payload.scenes.length > 0) {
                state.scenes = payload.scenes.slice();
                state.currentIndex = Number.isInteger(payload.startIndex) ? payload.startIndex : 0;
            } else if (state.phase === 'COMPLETED' || state.currentIndex >= state.scenes.length) {
                state.currentIndex = 0;
            }
            if (payload.projectName) config.projectName = payload.projectName;
            if (payload.selectors) config.selectors = Object.assign(config.selectors || {}, payload.selectors);
            state.paused = false;
            if (state.scenes.length === 0) {
                updateUi('⚠️ ไม่มีฉากในคิว กรุณาเพิ่มฉากจากแผงด้านข้าง');
                return;
            }
            runCurrentScene();
        } else if (cmd === 'pause_queue') {
            state.paused = !state.paused;
            if (state.paused) {
                clearTimers();
                state.phase = 'PAUSED';
                updateUi('⏸ หยุดชั่วคราว');
                emit('queue_paused', { index: state.currentIndex });
            } else {
                updateUi('▶ ทำงานต่อ...');
                emit('queue_resumed', { index: state.currentIndex });
                runCurrentScene();
            }
        } else if (cmd === 'stop_queue') {
            clearTimers();
            state.paused = false;
            state.phase = 'IDLE';
            state.currentIndex = 0;
            updateUi('⏹ หยุดการทำงานแล้ว');
            emit('queue_stopped', {});
        } else if (cmd === 'skip_scene') {
            clearTimers();
            emit('scene_status', { index: state.currentIndex, status: 'skipped' });
            state.currentIndex++;
            state.paused = false;
            runCurrentScene();
        } else if (cmd === 'pick_selector') {
            startPickMode(payload.role || 'prompt');
        }
    }

    // Pill button listeners
    shadow.getElementById('btnStart').addEventListener('click', () => handleCommand('start_queue', {}));
    shadow.getElementById('btnPause').addEventListener('click', () => handleCommand('pause_queue', {}));
    shadow.getElementById('btnSkip').addEventListener('click', () => handleCommand('skip_scene', {}));
    shadow.getElementById('btnStop').addEventListener('click', () => handleCommand('stop_queue', {}));
    shadow.getElementById('btnPick').addEventListener('click', () => {
        const nextRole = !config.selectors?.prompt ? 'prompt' : (!config.selectors?.generate ? 'generate' : 'prompt');
        startPickMode(nextRole);
    });

    // Global plugin hooks
    window.__novaPluginOnCommand = function (pluginId, cmd, payload) {
        if (pluginId === PLUGIN_ID) handleCommand(cmd, payload);
    };
    window.__novaPluginOnConfig = function (pluginId, newCfg) {
        if (pluginId === PLUGIN_ID && newCfg && typeof newCfg === 'object') {
            config = Object.assign(config, newCfg);
            if (Array.isArray(newCfg.scenes)) {
                state.scenes = newCfg.scenes.slice();
                updateUi(`อัปเดตคิว ${state.scenes.length} ฉากแล้ว`);
            }
        }
    };

    window.__novaPluginCleanups[PLUGIN_ID] = function () {
        state.destroyed = true;
        clearTimers();
        stopPickMode();
        if (hostEl && hostEl.parentNode) hostEl.parentNode.removeChild(hostEl);
    };

    updateUi('พร้อมทำงานบน Google Flow');
    emit('plugin_ready', { url: window.location.href });
})();
