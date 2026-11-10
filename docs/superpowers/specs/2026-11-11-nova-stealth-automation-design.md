# Nova Stealth Automation Engine — Design

**วันที่:** 2026-11-11
**สถานะ:** อนุมัติทิศทางแล้วโดยผู้ใช้ (ทางเลือก A — Edge-Identity + JS-layer spoofing)

---

## เป้าหมาย

ต่อยอด Nova Browser (tao/wry + WebView2) เป็นเอนจิน automation ที่มี anti-fingerprinting
ในตัว โดยยึดหลัก 3 ข้อ:

1. **Edge-Identity Honesty** — TLS/JA3 และ HTTP/2 ของ WebView2 พูดตรงว่า "ฉันคือ Edge"
   เราจึงไม่หลอกเรื่องที่หลอกไม่ได้: คงตัวตน Edge (UA ไม่แตะ) และปลอมเฉพาะค่าระดับ
   "เครื่อง" (canvas/WebGL/audio/hardware) ที่ต่างกันระหว่างเครื่องจริงอยู่แล้ว
2. **Consistent Profile** — profile เดียว = เครื่องสมมติหนึ่งเครื่องที่สอดคล้องกันทุกค่า
   (WebGL renderer ↔ UA-CH platform ↔ screen ↔ hardware ต้องเข้ากัน) ไม่สุ่มมั่ว
3. **Deterministic Farbling** — noise (canvas/audio/ClientRects) ผูก seed กับ
   `profile_id + eTLD+1` แบบ Brave: เว็บเดียวกัน session เดียว = fingerprint เดิมเสมอ
   ต่างเว็บ = ต่างค่า

**เกณฑ์ความสำเร็จ:**

- Playwright `connectOverCDP` ต่อ Nova ได้ และขับเคลื่อน navigation/input ได้จริง
- Fingerprint consistency validator (unit test) ผ่านทุก template ในชุด
- Smoke test กับเว็บตรวจ fingerprint (bot.sannysoft.com, CreepJS, FingerprintJS demo,
  browserleaks) ผ่านฝั่ง client checks ในกรณีทั่วไป
- เว็บ strict anti-bot ที่ใช้งานปกติได้ใน v6.4.2 ยังใช้งานได้ (ไม่ถดถอย)

## ขอบเขตที่ไม่ทำ (สมัครใจ)

- TLS/JA3, HTTP/2 fingerprint rewrite (engine-level — และไม่ต้องแก้เพราะคงตัวตน Edge)
- Font-probe randomization (เสี่ยงเพี้ยน layout มากกว่าที่ได้)
- Interactive challenge solving (Cloudflare Turnstile กดเอง) — เป็นเรื่อง IP/behavior
- ไม่ optimize เป็นเครื่องมือสร้างบัญชีขยะ / scraping ขนาดใหญ่ฝ่าฝืน ToS — มุ่ง
  anti-fingerprinting เพื่อ privacy และ automation งานส่วนตัว

## โครงสร้าง subsystem ใหม่

```
src/stealth/       (subsystem ใหม่ 1)
├── mod.rs          FingerprintProfile + config + gate ต่อ tab/profile
├── profile.rs      Machine templates + generator + consistency validator
├── injector.rs     สร้าง JS payload (รูปแบบเดียวกับ INJECTED_ENGINE_JS)
└── anti_detect.js  spoofing payload → init script (include_str)

src/automation/    (subsystem ใหม่ 2)
├── mod.rs          Automation mode config + lifecycle
└── runner.rs       (Phase 2) workflow runner
```

main.rs คงหน้าที่ orchestrate เท่านั้น — โค้ด pub fn ที่ main.rs เรียกใช้เท่านั้น

---

## 1. Stealth Layer

### 1.1 FingerprintProfile model

```rust
pub struct FingerprintProfile {
    pub id: Uuid,
    pub name: String,                 // "Work", "Scraper A"
    pub machine_template: MachineTemplate, // มาจากชุดเครื่องจริง ไม่ใช่ค่าสุ่มมั่ว
    pub seed: u64,                    // entropy ของ profile
}
pub struct MachineTemplate {
    pub gpu_vendor: String,           // "Intel" / "NVIDIA" / "AMD"
    pub gpu_renderer: String,         // "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics ...)"
    pub gl_max_texture: u32,          // สอดคล้องกับ GPU template
    pub hw_concurrency: u8,           // จำนวน core ที่อ้าง
    pub device_memory: u8,            // GB ตาม template
    pub screen: ScreenSpec,           // 1920x1080 / 2560x1440 ...
}
```

Template อ้างอิงจาก **ชุดค่าเครื่องจริง** (ยึดเครื่อง Windows เป็นหลัก) — ทุกฟิลด์ใน
template ต้องเข้ากันเอง ตรวจโดย `validate_profile()` ที่รันเป็น unit test กับทุก template
ในชุด ครอบคลุม: renderer↔max_texture, hw_concurrency อยู่ในช่วงจริง (4–24), device_memory
เป็นค่าที่ `navigator.deviceMemory` เจอจริง (2/4/8), screen เข้ากับ DPR ที่อ้าง

### 1.2 Deterministic farbling

Noise ทั้งหมดใช้ seed เดียว ต่อ (profile, เว็บ):
`seed = hash(profile_id, eTLD+1, session_salt)` — session_salt สุ่มตอนเปิดโปรแกรม

- **Canvas**: noise บน readback path — `toDataURL`, `toBlob`, `getImageData`,
  รวม `OffscreenCanvas` — PRNG จาก seed, เพิ่ม LSB noise ต่อ pixel ต่อ readback
  (จุดละเอียด: readback เดียวกันซ้ำใน session เดียวต้องได้ผลเดิม → cache noise buffer
  ต่อ canvas element + size)
- **AudioContext**: LSB noise ต่อ float sample บน `getChannelData`/`copyFromChannel`
  + `OfflineAudioContext` fingerprint sum จะเบี่ยงเล็กน้อยแบบ deterministic
  (ปิดบน strict sites ที่พังเว็บ)
- **ClientRects**: `getBoundingClientRect` จิบเศษส่วน ~0.1px ตาม seed — วัดตำแหน่ง
  element ได้ยังวิชวลเดิม

### 1.3 Anti-hook hardening

- ทุก hook ผ่าน **toString masking**: `Function.prototype.toString` ถูก patch ให้
  source ของฟังก์ชันที่ hook ไว้คืนเป็น native string จาก lookup table
- ใช้ `Object.defineProperty` บน prototype เสมอ (ไม่ใช่ Proxy ต่อ instance) — artifact น้อยสุด
- init script รันทุก frame รวม same-origin iframe → cross-realm probe ปลอดภัยโดย default
- strict sites ยังเดินตามนโยบาย v6.4.2: บนเว็บใน `__NOVA_STRICT_SITE` ให้ farbling
  canvas/audio ปิด (หรือ reduce) เพื่อไม่พังเว็บ — เว็บทำงานก่อน เพราะเว็บพัง = fingerprint ต่างจากคนอื่นทันที

---

## 2. Automation Layer

### 2.1 Phase 1 — CDP endpoint (เกือบฟรี)

WebView2 รับ `--remote-debugging-port=N` ผ่าน `ICoreWebView2EnvironmentOptions::
put_AdditionalBrowserArguments` เข้าถึงผ่าน `with_webview` ของ wry → Chromium จริงเปิด
CDP endpoint ที่ `127.0.0.1:N` โดยตรง ไม่ต้องเขียน bridge เอง

- เปิดเฉพาะ **Automation Mode** (toggle ใน Settings + CLI flag `--automation`)
- CLI: `nova.exe --automation --cdp-port 9333`
- Bind 127.0.0.1 เท่านั้น, แสดง badge "AUTOMATION" ใน titlebar ระหว่างเปิด
- Playwright side: `chromium.connect_over_cdp("http://127.0.0.1:9333")` ใช้ contexts/pages ตาม tab

### 2.2 Phase 2 — Built-in runner

Workflow `.json` (ตัวอย่าง schema):

```json
{
  "profile": "work-profile",
  "steps": [
    {"act": "goto", "url": "https://example.com", "wait": "networkidle"},
    {"act": "type", "selector": "#q", "text": "nova", "charDelay": 30},
    {"act": "click", "selector": "button[type=submit]"},
    {"act": "extract", "selector": ".result", "attr": "text", "var": "r1"},
    {"act": "screenshot", "path": "out.png"},
    {"act": "wait", "selector": ".done", "timeout": 8000}
  ]
}
 acts: goto|click|type|extract|screenshot|wait|assert|set_viewport
```

- รันบน CDP เดียวกับ Phase 1 (Runtime.evaluate + Input domain — input เป็น trusted events)
- ผูก workflow กับ stealth profile ที่เก็บไว้แต่ละงาน
- ผลลัพธ์ log ต่อ step รายงานไป UI (Nova Panel ผ่าน IPC `postInternal` + secret เดิม) และ CLI —
  exit code ตามความสำเร็จของ workflow

---

## 3. Integration กับโค้ดเดิม

- `main.rs` (2,469 บรรทัด) ไม่ขยายต่อ — เพิ่ม `mod stealth; mod automation;` + จุดเรียกเล็กๆ:
  parse CLI flag → automation mode → environment options → init-script ผนวก payload จาก stealth
- init script ปัจจุบัน (`INJECTED_ENGINE_JS`) คงเดิมทุกบรรทัด — stealth payload เป็น init
  script **ที่สอง** แยกต่างหาก ผูกกับ profile ที่ active ของ tab นั้น
- strict-site list ใน injected.js เดิมใช้ต่อ — injector.rs ตรวจ host ตอนสร้าง init script
  และผ่าน flag `__NOVA_STRICT_FLAG` (placeholder แทนค่าด้วย format! เช่นเดียวกับ
  `__NOVA_SECRET_PLACEHOLDER` ที่ main.rs ใช้อยู่) เพื่อ reduce farbling บน strict sites
- `nova_browser_data.json` เก็บ stealth profiles (id/name/template/seed) — schema ใหม่เพิ่ม field
  `stealth_profiles` (optional, เวอร์ชันเก่าอ่านได้)

## 4. Testing

1. **Consistency validator** (unit test ใน profile.rs): รันกับทุก template ในชุด — ต้องผ่าน
   renderer↔max_texture, concurrency/memory/screen coherence
2. **Dogfood smoke tests**: สคริปต์ automation ของ Nova เอง (Playwright) ยิงไปที่
   bot.sannysoft.com / CreepJS / FingerprintJS demo / browserleaks → ถ่าย screenshot ต่อ build
   ผลลัพธ์เป็น screenshot artifacts ต่อ build (local runs หรือ CI)
3. **Regression ของ strict sites**: เปิดเว็บ strict list ต่อหน้า (manual checklist) — ยัง login/
   checkout ได้
4. `cargo +stable clippy` ต้องสะอาดตามข้อตกลงเดิม

## 5. ข้อจำกัดที่ยอมรับ (honest limits)

- TLS/JA3, HTTP/2, IP = engine-level แก้ไม่ได้ — แต่สอดคล้องกับตัวตน Edge โดย design
- Interactive challenge (Turnstile/hCaptcha interactive) = เรื่อง IP/behavior นอกขอบเขต
- Font-probe randomization ข้าม (เสี่ยงเพี้ยน layout) — จดไว้เป็น future work
- Chromium/WebView2 อัปเดต (Evergreen runtime) อาจเปลี่ยน behavior รายเดือน —
  smoke tests คือกลไกตรวจ (ตรวจต่อ build)

## 6. Milestones

- **M1 — Stealth Layer**: src/stealth/ + validator + anti_detect.js + integration กับ init
  script pipeline + strict-site reduce (build ผ่าน + unit test ผ่าน + smoke ผ่าน)
- **M2 — Automation Mode**: CLI flags + environment options + UI toggle + badge (CDP ต่อได้จริง)
- **M3 — Runner**: workflow runner + panel integration

## 7. ความเสี่ยงหลัก

| ความเสี่ยง | การรับมือ |
|---|---|
| Chromium/WebView2 Evergreen อัปเดตเปลี่ยน fingerprint surface | smoke tests ต่อ build + template DB ปรับได้ (ไม่ hardcode แข็ง) |
| Farbling พังเว็บบางเว็บ (canvas ถูกใช้จริง เช่น editor/game) | strict list + ตรวจ pixel-exact บนเว็บที่ใช้ canvas ทำงาน — ปิด farbling บนเว็บที่ canvas เป็น functional |
| Hook ถูกตรวจจับ (toString/cross-realm) | toString masking + defineProperty-on-prototype + smoke กับ CreepJS |
| Automation Mode เปิด CDP ทิ้งไว้ = ความเสี่ยง localhost attack surface | bind 127.0.0.1, เปิดเฉพาะเมื่อ flag/toggle, badge เตือนชัดเจน, ปิดเมื่อออก |

---

## สรุป

Nova Stealth Automation Engine = ตัวตน Edge จริง (TLS สอดคล้องโดยธรรมชาติ) + machine-level
spoofing แบบ consistent-profile + deterministic farbling ผูกเว็บ + CDP automation
โดยไม่สร้าง bridge เอง ทั้งหมดแยกเป็น subsystem `stealth/` + `automation/` ใหม่ทั้งหมด
โดย main.rs ไม่โตขึ้น
