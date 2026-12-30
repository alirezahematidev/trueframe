//! Compares a reference render with an actual one.
//!
//! Images are never resized or shifted before measuring. Where sizes differ, pixels
//! that exist in only one image count as different. [`align`] looks for offsets, but
//! only as a diagnosis reported next to the unaligned numbers.

pub mod align;
pub mod color;
mod ignore;
mod image_io;
pub mod metrics;
pub mod regions;
mod render;
mod sample;

pub use ignore::{Area, Covers, Shape, COVER};
pub use image_io::{load, ImageInfo};
pub use sample::sample;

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
    /// `None` when the image is too small for five scales, or a part of it was left out.
    pub ms_ssim: Option<f64>,
    pub edges: metrics::Edges,
    pub mismatch_regions: Vec<regions::Mismatch>,
    pub mismatch_region_total: usize,
    pub regions: Vec<regions::RegionScore>,
    /// Share of the image that was left out. Every other number is about the rest.
    pub ignored_percent: f64,
    pub alignment: Option<align::Alignment>,
}

/// Paths of the images written next to the report.
#[derive(Debug, Serialize)]
pub struct Artifacts {
    pub heatmap: String,
    pub overlay: String,
    pub mask: String,
    /// Both images with their pictures covered, when any were.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub covered: Option<Pair>,
}

#[derive(Debug, Serialize)]
pub struct Pair {
    pub reference: String,
    pub actual: String,
}

pub fn compare(reference: &RgbaImage, actual: &RgbaImage, info: (ImageInfo, ImageInfo), named: &[NamedRegion], ignore: &[Area], o: &Options) -> (Report, metrics::Maps) {
    compare_covered(reference, actual, info, named, ignore, None, o)
}

fn compare_covered(reference: &RgbaImage, actual: &RgbaImage, info: (ImageInfo, ImageInfo), named: &[NamedRegion], ignore: &[Area], covers: Option<&Covers>, o: &Options) -> (Report, metrics::Maps) {
    let a = image_io::flatten(reference, o.background);
    let mut b = image_io::flatten(actual, o.background);
    let (w, h) = (a.width().max(b.width()) as usize, a.height().max(b.height()) as usize);
    let mut left_out = ignore::mask(ignore, w, h);
    if let Some(gray) = covers.map(|c| c.in_both(w, h)).filter(|g| g.contains(&true)) {
        left_out = Some(match left_out { None => gray, Some(m) => m.iter().zip(&gray).map(|(a, b)| *a || *b).collect() });
    }
    // Windows and edges next to an area that is left out must not see what is in it.
    if let Some(m) = &left_out {
        for (x, y, p) in b.enumerate_pixels_mut().filter(|(x, y, _)| m[*y as usize * w + *x as usize]) {
            if let Some(q) = a.get_pixel_checked(x, y) { *p = *q; }
        }
    }
    let ignored = left_out.is_some();
    let maps = metrics::Maps::new(&a, &b, o.delta_e_threshold, left_out);
    let (found, total) = regions::find(&maps, o);
    let report = Report {
        dimensions_match: a.dimensions() == b.dimensions(),
        exact: metrics::exact(&a, &b, &maps),
        color: metrics::color(&maps, o.delta_e_threshold),
        ssim: maps.mean_ssim(),
        // Its coarser scales mix pixels that count with others that do not.
        ms_ssim: if ignored { None } else { metrics::ms_ssim(&a, &b) },
        edges: metrics::edges(&maps),
        mismatch_regions: found,
        mismatch_region_total: total,
        regions: regions::score(&maps, named),
        ignored_percent: 100.0 * (1.0 - maps.counted() as f64 / maps.delta_e.len() as f64),
        alignment: (o.max_offset > 0).then(|| align::diagnose(&a, &b, o.max_offset)),
        reference: info.0,
        actual: info.1,
    };
    (report, maps)
}

pub fn compare_files(reference: &Path, actual: &Path, out: Option<&Path>, named: &[NamedRegion], ignore: &[Area], covers: &Covers, o: &Options) -> Result<(Report, Option<Artifacts>), DiffError> {
    let (ra, rb) = rayon::join(|| load(reference), || load(actual));
    let ((mut a, ia), (mut b, ib)) = (ra?, rb?);
    let covers = (!covers.is_empty()).then_some(covers);
    if let Some(c) = covers { rayon::join(|| ignore::paint(&mut a, &c.reference), || ignore::paint(&mut b, &c.actual)); }
    let (report, maps) = compare_covered(&a, &b, (ia, ib), named, ignore, covers, o);
    let artifacts = out.map(|dir| render::write(dir, &a, &b, &maps, covers.is_some(), o)).transpose()?;
    Ok((report, artifacts))
}

/// Covers the pictures in one image and writes it to `out`.
pub fn cover_file(path: &Path, areas: &[Area], out: &Path) -> Result<(), DiffError> {
    let (mut img, _) = load(path)?;
    ignore::paint(&mut img, areas);
    img.save(out).map_err(|e| DiffError::Write(out.display().to_string(), e.to_string()))
}

#[cfg(test)]
mod tests;
