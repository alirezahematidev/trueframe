use super::*;
use color::{ciede2000, to_lab};
use image::Rgba;

fn canvas(w: u32, h: u32) -> RgbaImage {
    RgbaImage::from_pixel(w, h, Rgba([255; 4]))
}
fn fill(i: &mut RgbaImage, x: u32, y: u32, w: u32, h: u32, c: [u8; 3]) {
    for yy in y..y + h {
        for xx in x..x + w { i.put_pixel(xx, yy, Rgba([c[0], c[1], c[2], 255])); }
    }
}
fn info(i: &RgbaImage) -> ImageInfo {
    ImageInfo { width: i.width(), height: i.height(), color_type: "rgba8".into(), has_transparency: false, icc_profile_bytes: None }
}
fn run(a: &RgbaImage, b: &RgbaImage, r: &[NamedRegion]) -> Report {
    compare(a, b, (info(a), info(b)), r, &Options::default()).0
}

#[test]
fn ciede2000_matches_published_test_data() {
    // Sharma, Wu, Dalal (2005), table 1. These pairs cover each hue and rotation branch.
    for (p, q, want) in [
        ([50.0, 2.6772, -79.7751], [50.0, 0.0, -82.7485], 2.0425),
        ([50.0, -1.3802, -84.2814], [50.0, 0.0, -82.7485], 1.0000),
        ([50.0, 0.0, 0.0], [50.0, -1.0, 2.0], 2.3669),
        ([50.0, 2.49, -0.001], [50.0, -2.49, 0.0009], 7.1792),
        ([50.0, 2.5, 0.0], [73.0, 25.0, -18.0], 27.1492),
        ([60.2574, -34.0099, 36.2677], [60.4626, -34.1751, 39.4387], 1.2644),
        ([22.7233, 20.0904, -46.6940], [23.0331, 14.9730, -42.5619], 2.0373),
        ([2.0776, 0.0795, -1.1350], [0.9033, -0.0636, -0.5514], 0.9082),
    ] {
        assert!((ciede2000(p, q) - want).abs() < 1e-4, "{p:?} {q:?}: {}", ciede2000(p, q));
        assert!((ciede2000(q, p) - want).abs() < 1e-4, "not symmetric");
    }
    let red = to_lab([255, 0, 0]);
    for (v, want) in red.iter().zip([53.2408, 80.0925, 67.2032]) { assert!((v - want).abs() < 0.01, "{red:?}"); }
}

#[test]
fn identical_images_are_perfect() {
    let mut a = canvas(200, 200);
    fill(&mut a, 20, 20, 60, 60, [30, 90, 200]);
    let r = run(&a, &a, &[]);
    assert_eq!((r.exact.different_pixels, r.mismatch_region_total), (0, 0));
    assert!((r.ssim - 1.0).abs() < 1e-6 && (r.ms_ssim.unwrap() - 1.0).abs() < 1e-6);
    assert_eq!(r.edges.similarity, 1.0);
    assert_eq!(r.alignment.unwrap().offset, (0, 0));
}

#[test]
fn a_known_change_is_measured_exactly() {
    let a = canvas(100, 100);
    let mut b = a.clone();
    fill(&mut b, 10, 20, 10, 10, [0, 0, 0]);
    let regions = [("hit", 10., 20., 10., 10.), ("half", 10., 20., 20., 10.), ("clean", 50., 50., 10., 10.), ("outside", 500., 0., 5., 5.)]
        .map(|(id, x, y, w, h)| NamedRegion { id: id.into(), rect: Rect::new(x, y, w, h) });
    let r = run(&a, &b, &regions);
    assert_eq!(r.exact.different_pixels, 100);
    assert_eq!(r.exact.different_percent, 1.0);
    assert!((r.exact.mean_absolute_error - 2.55).abs() < 1e-9);
    assert!((r.color.max_delta_e - 100.0).abs() < 0.01);
    assert_eq!(r.mismatch_regions[0].rect, Rect::new(10., 20., 10., 10.));
    let pct: Vec<_> = r.regions.iter().map(|r| (r.id.as_str(), r.different_percent)).collect();
    assert_eq!(pct, [("hit", 100.0), ("half", 50.0), ("clean", 0.0)]);
    assert!(r.edges.precision < 0.1 && r.ssim < 1.0);
}

#[test]
fn size_differences_count_against_the_result() {
    let r = run(&canvas(100, 100), &canvas(100, 120), &[]);
    assert!(!r.dimensions_match);
    assert_eq!((r.exact.total_pixels, r.exact.unmatched_pixels, r.exact.different_pixels), (12000, 2000, 2000));
    assert_eq!(r.ms_ssim, None);
    let r = run(&canvas(100, 100), &canvas(200, 200), &[]);
    assert_eq!(r.alignment.unwrap().likely_device_pixel_ratio, Some(2.0));
}

#[test]
fn an_offset_is_diagnosed_but_not_forgiven() {
    let (mut a, mut b) = (canvas(120, 120), canvas(120, 120));
    for (i, dx, dy) in [(&mut a, 0, 0), (&mut b, 5, 3)] {
        fill(i, 20 + dx, 20 + dy, 40, 10, [0, 0, 0]);
        fill(i, 30 + dx, 60 + dy, 10, 30, [200, 0, 0]);
    }
    let r = run(&a, &b, &[]);
    let al = r.alignment.unwrap();
    assert_eq!(al.offset, (5, 3));
    assert!(al.error_aligned < 1e-9 && al.error_unaligned > 1.0);
    assert!(r.exact.different_pixels > 0);
}

#[test]
fn distant_mismatches_stay_separate_and_rank_by_weight() {
    let a = canvas(200, 100);
    let mut b = a.clone();
    fill(&mut b, 5, 5, 4, 4, [0, 0, 0]);
    fill(&mut b, 100, 50, 30, 30, [0, 0, 0]);
    fill(&mut b, 60, 90, 1, 1, [0, 0, 0]);
    let r = run(&a, &b, &[]);
    assert_eq!(r.mismatch_region_total, 2, "single pixels are below the minimum");
    assert_eq!(r.mismatch_regions[0].pixels, 900);
}

#[test]
fn transparency_is_flattened_onto_the_background() {
    let clear = RgbaImage::from_pixel(20, 20, Rgba([0, 0, 0, 0]));
    assert_eq!(run(&clear, &canvas(20, 20), &[]).exact.different_pixels, 0);
}

#[test]
fn ssim_ranks_structure_loss_below_a_faint_tint() {
    let mut a = canvas(200, 200);
    for i in 0..10 { fill(&mut a, 20, 10 + i * 18, 150, 6, [40, 40, 40]); }
    let mut tint = a.clone();
    tint.pixels_mut().for_each(|p| p[2] = p[2].saturating_sub(6));
    let (t, gone) = (run(&a, &tint, &[]), run(&a, &canvas(200, 200), &[]));
    assert!(t.exact.different_percent > 99.0 && t.ssim > 0.99, "{}", t.ssim);
    assert!(gone.ssim < 0.6 && gone.ms_ssim.unwrap() < t.ms_ssim.unwrap());
}

#[test]
fn files_round_trip_and_artifacts_are_written() {
    let dir = std::env::temp_dir().join(format!("pixelforge-diff-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let mut b = canvas(30, 30);
    fill(&mut b, 0, 0, 10, 10, [255, 0, 0]);
    let (pa, pb) = (dir.join("a.png"), dir.join("b.png"));
    canvas(30, 30).save(&pa).unwrap();
    b.save(&pb).unwrap();
    let (r, art) = compare_files(&pa, &pb, Some(&dir.join("out")), &[], &Options::default()).unwrap();
    assert_eq!(r.exact.different_pixels, 100);
    let heat = image::open(art.unwrap().heatmap).unwrap().to_rgb8();
    assert_eq!(heat.get_pixel(1, 1)[0], 255);
    assert_eq!(heat.get_pixel(1, 1)[2], 0);
    assert!(matches!(load(&dir.join("missing.png")), Err(DiffError::Read(..))));
    std::fs::remove_dir_all(&dir).unwrap();
}
