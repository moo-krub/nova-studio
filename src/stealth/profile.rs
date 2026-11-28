#![allow(dead_code)]

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct MachineTemplate {
    pub gpu_vendor: &'static str,
    pub gpu_renderer: &'static str,
    pub gl_max_texture: u32,
    pub hw_concurrency: u8,
    pub device_memory: u8, // navigator.deviceMemory cap 8 — เจอจริง 2/4/8
    pub screen: ScreenSpec,
}

#[derive(Debug, Clone, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct ScreenSpec {
    pub w: u32,   // ค่าจอจริง: 1280/1920/2560/3840
    pub h: u32,   // 720/800/1080/1200/1440/2160
    pub dpr: f64, // 1.0 / 1.25 / 1.5
}

// ชุดเครื่องจริงที่พบบ่อยบน Windows (validator ตรวจ coherence ทุกตัว)
pub const TEMPLATES: &[MachineTemplate] = &[
    MachineTemplate {
        gpu_vendor: "Intel",
        gpu_renderer: "ANGLE (Intel, Intel(R) Iris(R) Xe Graphics (0x000046A6) Direct3D11 vs_5_0 ps_5_0, D3D11)",
        gl_max_texture: 16384,
        hw_concurrency: 8,
        device_memory: 8,
        screen: ScreenSpec { w: 1920, h: 1080, dpr: 1.0 },
    },
    MachineTemplate {
        gpu_vendor: "NVIDIA",
        gpu_renderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 (0x00002503) Direct3D11 vs_5_0 ps_5_0, D3D11)",
        gl_max_texture: 32768,
        hw_concurrency: 16,
        device_memory: 8,
        screen: ScreenSpec { w: 2560, h: 1440, dpr: 1.0 },
    },
    MachineTemplate {
        gpu_vendor: "AMD",
        gpu_renderer: "ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001638) Direct3D11 vs_5_0 ps_5_0, D3D11)",
        gl_max_texture: 16384,
        hw_concurrency: 6,
        device_memory: 4,
        screen: ScreenSpec { w: 2560, h: 1440, dpr: 1.25 },
    },
];

pub fn validate_template(t: &MachineTemplate) -> Result<(), String> {
    if !t.gpu_renderer.starts_with("ANGLE (") {
        return Err("renderer ต้องขึ้นด้วย ANGLE ( (D3D11 string ของ Chromium บน Windows)".into());
    }
    if !t.gpu_renderer.contains(t.gpu_vendor) {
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
        bad.gl_max_texture = 123; // ไม่ใช่ค่า D3D11 จริง
        assert!(validate_template(&bad).is_err());
    }
}
