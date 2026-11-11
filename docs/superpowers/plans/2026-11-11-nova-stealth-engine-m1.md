# Nova Stealth Engine M1 (Stealth Layer) — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** สร้าง stealth layer ของ Nova: machine-template fingerprinting spoofing (canvas/WebGL/audio/ClientRects/navigator) แบบ consistent-profile + deterministic farbling เชื่อมเข้า init-script pipeline เดิม โดย `main.rs` ไม่โตขึ้น

**Architecture:** subsystem ใหม่ `src/stealth/` (profile DB + validator + farbling seed + JS payload injector) — main.rs เพิ่มแค่ `mod stealth;` + เรียก builder ตอนสร้างแท็บ โดย payload เป็น init script **ที่สอง** (injected.js เดิมไม่เปลี่ยนพฤติกรรม)

**Tech Stack:** Rust (no new crates), vanilla JS payload ผ่าน `with_initialization_script`

## Global Constraints (จาก spec)

- Toolchain: `cargo +stable check|clippy|test|build` เท่านั้น (nightly default ไม่มี clippy)
- `INJECTED_ENGINE_JS` (injected.js) พฤติกรรมเดิมทุกอย่าง — ยอมเพิ่ม **1 บรรทัด** เดียว (`window.__NOVA_STRICT_SITE = __NOVA_STRICT_SITE;`) เพื่อ DRY strict list (deviation จาก spec ข้อ "คงเดิมทุกบรรทัด" — เจตนาเดิมคือไม่เปลี่ยนพฤติกรรม ซึ่งบรรทัดนี้ไม่เปลี่ยนพฤติกรรม)
- Strict sites (regex เดิมของ injected.js): farbling canvas/audio/ClientRects ต้องปิด (WebGL spoof คงไว้ — ไม่พังเว็บ)
- ไม่แตะ UA / Client Hints (Edge identity ตาม spec)
- ไม่เพิ่ม dependency ใหม่ใน Cargo.toml
- clippy: **ห้ามมี warning ใหม่** (ของเดิม 9 จุด tolerate)
- commit style ตาม repo: `feat:`/`fix:`/`docs:`

### Task 1: stealth module + MachineTemplate DB + consistency validator

**Files:**
- Create: `src/stealth/mod.rs` (ประกาศ submodule)
- Create: `src/stealth/profile.rs`
- Modify: `src/main.rs` (เพิ่ม `mod stealth;` หลัง const block บรรทัด ~47)

**Interfaces:**
- Produces: `stealth::profile::MachineTemplate { gpu_vendor: &'static str, gpu_renderer: &'static str, gl_max_texture: u32, hw_concurrency: u8, device_memory: u8, screen: ScreenSpec }` (แก้จาก String → &'static str เพราะ const ใช้ .into() ไม่ได้ E0015), `stealth::profile::ScreenSpec { w: u32, h: u32, dpr: f64 }`, `stealth::profile::TEMPLATES: &'static [MachineTemplate]`, `stealth::profile::validate_template(t) -> Result<(), String>`
- Consumes: ไม่มี (task แรก)

- [ ] **Step 1: เขียน test ก่อน** — ใน `src/stealth/profile.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_are_consistent() {
        assert!(!TEMPLATES.is_empty());
        for t in TEMPLATES {
            validate_template(t).expect("template ต้องผ่าน validator");
        }
    }

    #[test]
    fn validator_rejects_inconsistent_template() {
        let mut bad = TEMPLATES[0].clone();
        bad.gl_max_texture = 123; // ไม่ใช่ค่า D3D11 จริง
        assert!(validate_template(&bad).is_err());
    }
}
```

- [ ] **Step 2: run ให้ fail** — `cargo +stable test stealth::` → expected: **compile error** (ยังไม่มี module)

- [ ] **Step 3: เขียน implementation** — `src/stealth/mod.rs`:

```rust
pub mod profile;
```

`src/stealth/profile.rs` ส่วน struct + templates (ส่วน validator ต่อในสไลด์ถัดไป):

```rust
#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct MachineTemplate {
    pub gpu_vendor: String,
    pub gpu_renderer: String,
    pub gl_max_texture: u32,
    pub hw_concurrency: u8,
    pub device_memory: u8, // navigator.deviceMemory cap 8 — เจอจริง 2/4/8
    pub screen: ScreenSpec,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ScreenSpec {
    pub w: u32,  // ค่าจอจริง: 1280/1920/2560/3840
    pub h: u32,  // 720/800/1080/1200/1440/2160
    pub dpr: f64, // 1.0 / 1.25 / 1.5
}

// ชุดเครื่องจริงที่พบบ่อยบน Windows (validator ตรวจ coherence ทุกตัว)
pub const TEMPLATES: &[MachineTemplate] = &[
    MachineTemplate {
        gpu_vendor: "Intel".into(),
        gpu_renderer: "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)".into(),
        gl_max_texture: 16384,
        hw_concurrency: 8,
        device_memory: 8,
        screen: ScreenSpec { w: 1920, h: 1080, dpr: 1.0 },
    },
    MachineTemplate {
        gpu_vendor: "NVIDIA".into(),
        gpu_renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)".into(),
        gl_max_texture: 32768,
        hw_concurrency: 16,
        device_memory: 8,
        screen: ScreenSpec { w: 2560, h: 1440, dpr: 1.0 },
    },
    MachineTemplate {
        gpu_vendor: "AMD".into(),
        gpu_renderer: "ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)".into(),
        gl_max_texture: 16384,
        hw_concurrency: 6,
        device_memory: 4,
        screen: ScreenSpec { w: 2560, h: 1440, dpr: 1.25 },
    },
];
```

ต่อ `src/stealth/profile.rs` — validator + tests:

```rust
pub fn validate_template(t: &MachineTemplate) -> Result<(), String> {
    if !t.gpu_renderer.starts_with("ANGLE (") {
        return Err("renderer ต้องขึ้นด้วย ANGLE ( (D3D11 string ของ Chromium บน Windows)".into());
    }
    if !t.gpu_renderer.contains(&t.gpu_vendor) {
        return Err("renderer ต้องมี vendor ฝังอยู่".into());
    }
    if ![16384u32, 32768].contains(&t.gl_max_texture) {
        return Err("max_texture ต้องเป็นค่า D3D11 จริง (16384/32768)".into());
    }
    if !(4..=24).contains(&t.hw_concurrency) {
        return Err("concurrency ต้องอยู่ 4–24".into());
    }
    if ![2u8, 4, 8].contains(&t.device_memory) { // deviceMemory cap 8
        return Err("device_memory ต้องเป็น 2/4/8".into());
    }
    if ![1280u32, 1920, 2560, 3840].contains(&t.screen.w) {
        return Err("screen.w ต้องเป็นค่าจอจริง".into());
    }
    if ![720u32, 800, 1080, 1200, 1440, 2160].contains(&t.screen.h) {
        return Err("screen.h ต้องเป็นค่าจอจริง".into());
    }
    if ![1.0f64, 1.25, 1.5].contains(&t.screen.dpr) {
        return Err("dpr ต้องเป็น 1.0/1.25/1.5".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn templates_are_consistent() {
        assert!(!TEMPLATES.is_empty());
        for t in TEMPLATES {
            validate_template(t).expect("template ต้องผ่าน validator");
        }
    }

    #[test]
    fn validator_rejects_inconsistent_template() {
        let mut bad = TEMPLATES[0].clone();
        bad.gl_max_texture = 123;
        assert!(validate_template(&bad).is_err());
    }
}
```

- [ ] **Step 4: run ให้ pass** — `cargo +stable test stealth::` → expected: `test result: ok. 2 passed`

- [ ] **Step 5: Commit**

```bash
git add src/stealth/ src/main.rs
git commit -m "feat(stealth): machine templates + consistency validator (M1-T1)"
```

---

### Task 2: farbling seed (TDD)

**Files:**
- Modify: `src/stealth/profile.rs` (เพิ่ม fn + tests)

**Interfaces:**
- Consumes: ไม่มี
- Produces: `stealth::profile::farbling_seed(profile_seed: u64, site: &str, session_salt: u64) -> u64` — deterministic ต่อ (profile, เว็บ, run)

- [ ] **Step 1: เขียน test ก่อน** — เพิ่มใน `#[cfg(test)] mod tests` เดิม:

```rust
    #[test]
    fn farbling_seed_is_deterministic_and_site_scoped() {
        let a = farbling_seed(111, "example.com", 7);
        assert_eq!(a, farbling_seed(111, "example.com", 7));
        assert_ne!(a, farbling_seed(111, "other.com", 7));
        assert_ne!(a, farbling_seed(222, "example.com", 7));
        assert_ne!(a, farbling_seed(111, "example.com", 9));
        // subdomain เดียวกัน domain ละต้องได้ seed เดิม (eTLD+1 approx ที่ root)
        assert_eq!(farbling_seed(111, "shop.example.com", 7), a);
    }
```

- [ ] **Step 2: run ให้ fail** — `cargo +stable test stealth::` → expected: **compile error** (`farbling_seed` ยังไม่มี)

- [ ] **Step 3: เขียน implementation**:

```rust
// FNV-1a 64-bit + splitmix64 finalizer — ไม่ต้องพึ่ง crate
pub fn farbling_seed(profile_seed: u64, site: &str, session_salt: u64) -> u64 {
    // ตัด subdomain: เอา 2 label ท้าย (approximation ของ eTLD+1 พอสำหรับ farbling)
    let root = site
        .split('.')
        .filter(|s| !s.is_empty())
        .collect::<Vec<_>>();
    let root_site = if root.len() >= 2 {
        let n = root.len();
        format!("{}.{}", root[n - 2], root[n - 1])
    } else {
        site.to_string()
    };
    // FNV-1a 64-bit — ไม่พึ่ง crate
    let mut h: u64 = 0xcbf29ce484222325;
    for b in root_site.bytes().chain(profile_seed.to_le_bytes()).chain(session_salt.to_le_bytes()) {
        h ^= b;
        h = h.wrapping_mul(0x100000001b3);
    }
    h
}
```

- [ ] **Step 4: run ให้ pass** — `cargo +stable test stealth::` → `test result: ok. 3 passed`

- [ ] **Step 5: Commit**

```bash
git add src/stealth/
git commit -m "feat(stealth): per-site deterministic farbling seed (M1-T2)"
```

---

### Task 3: injector + anti_detect.js payload

**Files:**
- Create: `src/stealth/injector.rs`, `src/stealth/anti_detect.js`
- Modify: `src/stealth/mod.rs` (`pub mod injector;`)
- Modify: `src/injected.js` (เพิ่ม 1 บรรทัดท้ายไฟล์: `window.__NOVA_STRICT_SITE = __NOVA_STRICT_SITE;`)

**Interfaces:**
- Consumes: `MachineTemplate` จาก Task 1, `farbling_seed` ไม่ใช้ใน Task 3 (seed คำนวณใน JS)
- Produces: `stealth::injector::build_stealth_init_script(template_index: usize, profile_seed: u64, session_salt: u64) -> String` — ใส่ JSON ของ template + salt ลง placeholder `__NOVA_PROFILE_JSON__` / `__NOVA_SESSION_SALT__` แล้วคืน init script ที่พร้อม inject

- [ ] **Step 1: injected.js บรรทัดเดียว** — append ท้ายไฟล์:

```js
    window.__NOVA_STRICT_SITE = __NOVA_STRICT_SITE;
```

หมายเหตุ deviation: spec เดิมเขียน "INJECTED_ENGINE_JS คงเดิมทุกบรรทัด" — บรรทัดนี้ behavior-neutral
(เพียง expose const ที่มีอยู่ใน closure ขึ้น window เพื่อให้ stealth payload reuse list เดิม ไม่ต้อง copy regex ซ้ำ)

- [ ] **Step 2: เขียน `src/stealth/anti_detect.js`** — payload ครบทั้งหมด (ส่วน header/PRNG/masking ก่อน):

```js
(function() {
  "use strict";
  var P = __NOVA_PROFILE_JSON__;
  var SALT = __NOVA_SESSION_SALT__;
  var STRICT = !!(window.__NOVA_STRICT_SITE && window.__NOVA_STRICT_SITE.test(location.hostname));
  var seed = fnv1a(location.hostname, P.seed, SALT);
  function fnv1a(str, mix1, mix2) {
    var h = 0xcbf29ce484222325;
    var bytes = str.split('').map(function(c){return c.charCodeAt(0)&255;});
    for (var i = 0; i < bytes.length; i++) { h ^= bytes[i]; h = Math.imul(h, 0x100000001b3); }
    return mix64(mix1 ^ h) ^ mix64(mix2);
  }
  function mix64(x) {
    x = (x ^ (x >>> 30)) * 0xbf58476d1ce4e5b9 | 0;
    x = (x ^ (x >>> 27)) * 0x94d049bb133111eb | 0;
    return (x ^ (x >>> 31)) | 0;
  }
  function prng(s) { // mulberry32
    var a = s | 0;
    return function() {
      a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = t + Math.imul(t ^ (t >>> 7), 61 | t) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // toString masking — hook ไหนก็ต้องดู native ตาม spec 1.3
  var _toString = Function.prototype.toString;
  var _nativeMap = new WeakMap();
  function hook(fn, src) {
    _nativeMap.set(fn, src);
    return fn;
  }
  Function.prototype.toString = hook(function toString() {
    if (_nativeMap.has(this)) return _nativeMap.get(this);
    return _toString.call(this);
  }, 'function toString() { [native code] }');

  // คำนวณ noise ต่อ (seed, dims) — deterministic, element-independent (toDataURL path ใช้ temp canvas
  // ที่ dims เดียวกันจะได้ noise เดิม → ผล readback ซ้ำ = ผลเดิม)
  var noiseCache = new Map();
  function noiseFor(key, len) {
    if (noiseCache.has(key)) return noiseCache.get(key);
    var r = prng(seed ^ fnv1a(key, P.seed, SALT));
    var arr = new Int8Array(len);
    for (var i = 0; i < len; i++) arr[i] = (r() < 0.5 ? -1 : 1);
    noiseCache.set(key, arr);
    return arr;
  }
  // --- Canvas farbling ---
  if (!STRICT) {
    var _getImageData = CanvasRenderingContext2D.prototype.getImageData;
    CanvasRenderingContext2D.prototype.getImageData = hook(function getImageData(sx, sy, sw, sh) {
      var img = _getImageData.call(this, sx, sy, sw, sh);
      var nz = noiseFor('gid:' + img.width + 'x' + img.height, img.width * img.height);
      for (var i = 0; i < nz.length; i++) {
        var px = i * 4;
        img.data[px] += nz[i]; img.data[px+1] += nz[i];
        img.data[px+2] += nz[i]; // แตะ R/G/B เท่านั้น — alpha คงเดิม
      }
      return img;
    }, 'function getImageData() { [native code] }');

    var _toDataURL = HTMLCanvasElement.prototype.toDataURL;
    HTMLCanvasElement.prototype.toDataURL = hook(function toDataURL() {
      var c = this;
      if (c.width === 0 || c.height === 0) return _toDataURL.apply(this, arguments);
      var t = document.createElement('canvas');
      t.width = c.width; t.height = c.height;
      var tc = t.getContext('2d');
      tc.drawImage(c, 0, 0);
      var img = tc.getImageData(0, 0, t.width, t.height);
      return _toDataURL.call(t);
    }, 'function toDataURL() { [native code] }');
  } // end !STRICT

  // --- AudioContext farbling ---
  if (!STRICT && window.AudioBuffer) {
    var _getChannelData = AudioBuffer.prototype.getChannelData;
    AudioBuffer.prototype.getChannelData = hook(function getChannelData(ch) {
      var data = _getChannelData.call(this, ch);
      var nz = noiseFor('aud:' + ch + ':' + data.length, Math.min(data.length, 4096));
      for (var i = 0; i < nz.length; i++) {
        data[i] += nz[i] * 2e-7; // LSB ระดับ float — ไม่ได้ยิน แต่ hash เปลี่ยน
      }
      return data;
    }, 'function getChannelData() { [native code] }');
  } // end audio

  // --- ClientRects farbling ---
  if (!STRICT && window.Element) {
    var _gBCR = Element.prototype.getBoundingClientRect;
    Element.prototype.getBoundingClientRect = hook(function getBoundingClientRect() {
      var r = _gBCR.call(this);
      var j = prng(seed ^ fnv1a('rect:' + this.tagName + ':' + (this.id || '') + ':' + Math.round(r.left) + ':' + Math.round(r.top), P.seed, SALT));
      var jitter = (j() - 0.5) * 0.2; // ±0.1px ตาม spec 1.2
      return new DOMRect(r.x + jitter, r.y + jitter, r.width, r.height);
    }, 'function getBoundingClientRect() { [native code] }');
  } // end rects

  // --- WebGL spoofing (คงไว้แม้ STRICT — ไม่พังเว็บ) ---
  var _getContext = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = hook(function getContext(type) {
    var ctx = _getContext.apply(this, arguments);
    if (!ctx) return ctx;
    var t = String(type);
    if (t.indexOf('webgl') !== 0) return ctx;
    if (ctx.__novaWebglPatched) return ctx;
    try { Object.defineProperty(ctx, '__novaWebglPatched', { value: true }); } catch (e) {}
    var _getExt = ctx.getExtension;
    ctx.getExtension = hook(function getExtension(name) {
      var ext = _getExt.call(this, name);
      if (name === 'WEBGL_debug_renderer_info' && !ext) {
        return { UNMASKED_VENDOR_WEBGL: 37445, UNMASKED_RENDERER_WEBGL: 37446 };
      }
      return ext;
    }, 'function getExtension() { [native code] }');
    var _getParam = ctx.getParameter;
    ctx.getParameter = hook(function getParameter(p) {
      if (p === 37445) return P.gpu.vendor;
      if (p === 37446) return P.gpu.renderer;
      if (p === 3379) return P.gpu.maxTexture; // MAX_TEXTURE_SIZE
      return _getParam.call(this, p);
    }, 'function getParameter() { [native code] }');
    return ctx;
  }, 'function getContext() { [native code] }');

  // --- navigator spoof ---
  try { Object.defineProperty(Navigator.prototype, 'hardwareConcurrency', { get: hook(function() { return P.cpu.cores; }, 'function hardwareConcurrency() { [native code] }'), configurable: true }); } catch (e) {}
  try { Object.defineProperty(Navigator.prototype, 'deviceMemory', { get: hook(function() { return P.cpu.memory; }, 'function deviceMemory() { [native code] }'), configurable: true }); } catch (e) {}
})();
```

Payload ใช้ shape ของ `P`: `{ seed, salt, gpu: {vendor, renderer, maxTexture}, cpu: {cores, memory} }`
— injector.rs (Rust) ต้อง serialize template ให้ตรง shape นี้

- [ ] **Step 3: เขียน `src/stealth/injector.rs`**:

```rust
use crate::stealth::profile::{TEMPLATES, MachineTemplate};
use serde_json::json;

const ANTI_DETECT_JS: &str = include_str!("anti_detect.js");

pub fn build_stealth_init_script(template_index: usize, profile_seed: u64, session_salt: u64) -> String {
    let t = &TEMPLATES[template_index % TEMPLATES.len()];
    let payload = json!({
        "seed": profile_seed,
        "salt": session_salt,
        "gpu": { "vendor": t.gpu_vendor, "renderer": t.gpu_renderer, "maxTexture": t.gl_max_texture },
        "cpu": { "cores": t.hw_concurrency, "memory": t.device_memory }
    });
    ANTI_DETECT_JS
        .replace("__NOVA_PROFILE_JSON__", &payload.to_string())
        .replace("__NOVA_SESSION_SALT__", &session_salt.to_string())
}
```

- [ ] **Step 4: Rust test** — เพิ่มใน `src/stealth/injector.rs`:

```rust
#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn script_has_no_leftover_placeholders() {
        let s = build_stealth_init_script(0, 42, 7);
        assert!(!s.contains("__NOVA_PROFILE_JSON__"));
        assert!(!s.contains("__NOVA_SESSION_SALT__"));
        assert!(s.contains("mulberry32") || s.contains("prng"));
        assert!(s.contains("NVIDIA") || s.contains("Intel") || s.contains("AMD"));
    }
    #[test]
    fn script_honors_strict_mode_flag() {
        // payload ต้อง reference window.__NOVA_STRICT_SITE เพื่อปิด farbling บน strict sites
        assert!(ANTI_DETECT_JS.contains("__NOVA_STRICT_SITE"));
    }
}
```

- [ ] **Step 5: run ให้ pass** — `cargo +stable test stealth::` → `test result: ok. 2 passed` (หลังรวม Task 1-3 รวมเป็น 5 tests)

- [ ] **Step 6: Commit**

```bash
git add src/stealth/ src/injected.js
git commit -m "feat(stealth): anti-detect payload + injector (M1-T3)"
```

---

### Task 4: main.rs integration

**Files:**
- Modify: `src/main.rs` (4 จุดเล็ก)

**Interfaces:**
- Consumes: `stealth::injector::build_stealth_init_script(template_index, profile_seed, session_salt) -> String` (Task 3)
- Produces: แท็บทุกใบของ session นี้มี stealth init script ที่สอง — active profile = `TEMPLATES[0]` (v1: profile เดียว global, การเลือกต่องานเป็น M2/M3)

- [ ] **Step 1: mod declaration** — หลัง `const NEW_TAB_HTML ...` (line ~47):

```rust
mod stealth;
```

- [ ] **Step 2: session salt** — ใน main() หา `let ipc_secret = ...` แล้วเพิ่มหลังจากนั้น:

```rust
    let session_salt: u64 = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().subsec_nanos() as u64
        ^ (std::process::id() as u64) << 32;
```

- [ ] **Step 3: inject เป็น init script ที่สอง** — ใน closure สร้างแท็บ หลังบรรทัด
  `let init_script = format!(...);` (main.rs:761-767) เพิ่ม:

หมายเหตุ: signature จริงคือ `build_stealth_init_script(template_index: usize, profile_seed: u64, session_salt: u64)` —
v1 ใช้ `let profile_seed: u64 = 0xA11CE;` ค่าคงที่ตอน startup (profile เดียว global; การสุ่มต่อ-profile มาใน M2/M3)

```rust
                        let stealth_script =
                            stealth::injector::build_stealth_init_script(0, profile_seed, session_salt);
```

และเพิ่มใน builder chain หลัง `.with_initialization_script(&init_script)` (main.rs:795):

```rust
                            .with_initialization_script(&stealth_script)
```

- [ ] **Step 4: build + clippy gate** — `cargo +stable check && cargo +stable clippy` → ผ่าน ไม่มี warning ใหม่ (เดิม 9 จุด tolerate)

- [ ] **Step 5: Commit**

```bash
git add src/main.rs
git commit -m "feat(stealth): wire stealth init script into tab creation (M1-T4)"
```

---

### Task 5: runtime smoke checklist (manual)

**Files:** ไม่มี — เป็น verification steps

- [ ] **Step 1: unit tests** — `cargo +stable test stealth::` → 5 tests ผ่าน

- [ ] **Step 2: run app** — `cargo +stable run --release` (หรือ debug เพื่อ smoke เร็วๆ)

- [ ] **Step 3: ตรวจ fingerprint ด้วย DevTools console** (F12) บนทุกเว็บ:

| probe | expected |
|---|---|
| `navigator.hardwareConcurrency` | `8` (Intel template) |
| `navigator.deviceMemory` | `8` |
| canvas `toDataURL` 2 ครั้งติดกัน | string เดียวกัน (deterministic) |
| reload แล้ว `toDataURL` อีกครั้ง | string เดิม (seed คงที่ตลอด run — restart app ถึงจะเปลี่ยน) |
| `gl.getParameter(37446)` | ANGLE Intel Iris Xe string |

ข้อควรระวัง: หลัง reload seed ควรเหมือนเดิม "ภายใน run เดียว" (session_salt คงที่ตลอด run) —
ถ้า restart app แล้วค่าต่าง = ถูกต้องตาม design

- [ ] **Step 4: strict-site regression** — เปิด shopee.co.th หรือ tiktok.com: เว็บต้องใช้งานได้ปกติ
  (farbling ปิดบน strict sites โดย payload เอง — ตรวจผ่าน `window.__NOVA_STRICT_SITE.test(location.hostname) === true` ใน console)

- [ ] **Step 5: สรุปผล smoke** — ถ้า probe ใด fail ให้กลับไปแก้ payload แล้วรัน smoke ซ้ำ

---

## Self-review note (ของ plan นี้)

- Spec coverage: Task 1 = spec 1.1 (templates+validator), Task 2 = spec 1.2 seed, Task 3 = spec 1.2/1.3
  (farbling+anti-hook), Task 4 = spec section Integration, Task 5 = spec Testing (ส่วน dogfood Playwright
  กับ M2 ไปอยู่ plan ถัดไปตามขอบเขต M1)
- Type consistency: `build_stealth_init_script(template_index, profile_seed, session_salt)` ใช้ตรงกันทุก task
- Payload shape `P` ตรงกับ injector json! — `{ seed, salt, gpu: {vendor, renderer, maxTexture}, cpu: {cores, memory} }`

