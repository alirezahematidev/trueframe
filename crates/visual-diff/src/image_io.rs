use crate::DiffError;
use image::{ColorType, GenericImageView, ImageDecoder, ImageReader, RgbImage, RgbaImage};
use serde::Serialize;
use std::path::Path;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageInfo {
    pub width: u32,
    pub height: u32,
    pub color_type: String,
    pub has_transparency: bool,
    /// An embedded ICC profile is recorded but not applied; pixels are read as sRGB.
    pub icc_profile_bytes: Option<usize>,
}

pub fn load(path: &Path) -> Result<(RgbaImage, ImageInfo), DiffError> {
    let name = path.display().to_string();
    let err = |e: &dyn std::fmt::Display| DiffError::Read(name.clone(), e.to_string());
    let mut decoder = ImageReader::open(path).map_err(|e| err(&e))?
        .with_guessed_format().map_err(|e| err(&e))?
        .into_decoder().map_err(|e| err(&e))?;
    let icc = decoder.icc_profile().ok().flatten().map(|p| p.len());
    let color: ColorType = decoder.color_type();
    let img = image::DynamicImage::from_decoder(decoder).map_err(|e| err(&e))?;
    let (width, height) = img.dimensions();
    if width == 0 || height == 0 {
        return Err(DiffError::Empty(name));
    }
    let rgba = img.to_rgba8();
    let info = ImageInfo {
        width, height,
        color_type: format!("{color:?}").to_lowercase(),
        has_transparency: rgba.pixels().any(|p| p[3] < 255),
        icc_profile_bytes: icc,
    };
    Ok((rgba, info))
}

pub fn flatten(img: &RgbaImage, bg: [u8; 3]) -> RgbImage {
    let mut out = RgbImage::new(img.width(), img.height());
    for (d, s) in out.pixels_mut().zip(img.pixels()) {
        let a = s[3] as u32;
        for c in 0..3 {
            d[c] = ((s[c] as u32 * a + bg[c] as u32 * (255 - a) + 127) / 255) as u8;
        }
    }
    out
}
