//! Compares a reference render with an actual one.
//!
//! Images are never resized or shifted before measuring. Where sizes differ, pixels
//! that exist in only one image count as different. [`align`] looks for offsets, but
//! only as a diagnosis reported next to the unaligned numbers.

pub mod align;
pub mod color;
mod image_io;
pub mod metrics;
pub mod regions;
mod render;

pub use image_io::{load, ImageInfo};

use geometry::Rect;
use image::RgbaImage;
use serde::{Deserialize, Serialize};
use std::path::Path;

#[derive(Debug, thiserror::Error)]
pub enum DiffError {
    #[error("cannot read image {0}: {1}")]
    Read(String, String),
    #[error("cannot write image {0}: {1}")]
    Write(String, String),
    #[error("image {0} has no pixels")]
    Empty(String),
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase", default, deny_unknown_fields)]
pub struct Options {
    /// Backdrop for transparent pixels in either image.
    pub background: [u8; 3],
    /// A pixel is a visible mismatch above this CIEDE2000 difference.
    pub delta_e_threshold: f32,
    /// Mismatched pixels closer than this are reported as one region.
    pub merge_distance: u32,
    /// Smallest region to report, in mismatched pixels.
    pub min_region_pixels: u32,
    pub max_regions: usize,
    /// Furthest offset the alignment diagnosis tries, in pixels. 0 disables it.
    pub max_offset: u32,
}

impl Default for Options {
    fn default() -> Self {
        // 2.3 is the usual "just noticeable difference" for Delta E.
        Options { background: [255; 3], delta_e_threshold: 2.3, merge_distance: 6, min_region_pixels: 4, max_regions: 50, max_offset: 16 }
    }
}

/// An area to score on its own, in image pixels.
#[derive(Debug, Clone, Deserialize)]
pub struct NamedRegion {
    pub id: String,
    pub rect: Rect,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub reference: ImageInfo,
    pub actual: ImageInfo,
    pub dimensions_match: bool,
    pub exact: metrics::Exact,
    pub color: metrics::ColorDiff,
    pub ssim: f64,
    /// `None` when the image is too small for five scales.
    pub ms_ssim: Option<f64>,
    pub edges: metrics::Edges,
    pub mismatch_regions: Vec<regions::Mismatch>,
    pub mismatch_region_total: usize,
    pub regions: Vec<regions::RegionScore>,
    pub alignment: Option<align::Alignment>,
}

/// Paths of the images written next to the report.
#[derive(Debug, Serialize)]
pub struct Artifacts {
    pub heatmap: String,
    pub overlay: String,
    pub mask: String,
}

pub fn compare(reference: &RgbaImage, actual: &RgbaImage, info: (ImageInfo, ImageInfo), named: &[NamedRegion], o: &Options) -> (Report, metrics::Maps) {
    let a = image_io::flatten(reference, o.background);
    let b = image_io::flatten(actual, o.background);
    let maps = metrics::Maps::new(&a, &b, o.delta_e_threshold);
    let (found, total) = regions::find(&maps, o);
    let report = Report {
        dimensions_match: a.dimensions() == b.dimensions(),
        exact: metrics::exact(&a, &b, &maps),
        color: metrics::color(&maps, o.delta_e_threshold),
        ssim: maps.mean_ssim(),
        ms_ssim: metrics::ms_ssim(&a, &b),
        edges: metrics::edges(&maps),
        mismatch_regions: found,
        mismatch_region_total: total,
        regions: regions::score(&maps, named),
        alignment: (o.max_offset > 0).then(|| align::diagnose(&a, &b, o.max_offset)),
        reference: info.0,
        actual: info.1,
    };
    (report, maps)
}

pub fn compare_files(reference: &Path, actual: &Path, out: Option<&Path>, named: &[NamedRegion], o: &Options) -> Result<(Report, Option<Artifacts>), DiffError> {
    let (ra, rb) = rayon::join(|| load(reference), || load(actual));
    let ((a, ia), (b, ib)) = (ra?, rb?);
    let (report, maps) = compare(&a, &b, (ia, ib), named, o);
    let artifacts = out.map(|dir| render::write(dir, &a, &b, &maps, o)).transpose()?;
    Ok((report, artifacts))
}

#[cfg(test)]
mod tests;
