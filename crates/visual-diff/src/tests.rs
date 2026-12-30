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
    compare(a, b, (info(a), info(b)), r, &[], &Options::default()).0
}
fn shape(x: f64, y: f64, w: f64, h: f64, r: f64) -> Shape {
    Shape { rect: Rect::new(x, y, w, h), radii: [r; 4], ellipse: false }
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
    let (r, art) = compare_files(&pa, &pb, Some(&dir.join("out")), &[], &[], &Covers::default(), &Options::default()).unwrap();
    assert_eq!(r.exact.different_pixels, 100);
    let heat = image::open(art.unwrap().heatmap).unwrap().to_rgb8();
    assert_eq!(heat.get_pixel(1, 1)[0], 255);
    assert_eq!(heat.get_pixel(1, 1)[2], 0);
    assert!(matches!(load(&dir.join("missing.png")), Err(DiffError::Read(..))));
    std::fs::remove_dir_all(&dir).unwrap();
}

/// A card on white with a picture of `size` in it, whose corners are cut or not.
fn card(picture: [u8; 3], round: bool, label: [u8; 3]) -> RgbaImage {
    let mut i = canvas(200, 200);
    fill(&mut i, 20, 20, 160, 100, picture);
    if round {
        for y in 0..200 {
            for x in 0..200 {
                let (cx, cy) = (x as f64 + 0.5, y as f64 + 0.5);
                let (dx, dy) = ((36.0 - cx).max(cx - 164.0).max(0.0), (36.0 - cy).max(cy - 104.0).max(0.0));
                if dx.hypot(dy) > 16.0 { i.put_pixel(x, y, Rgba([255; 4])); }
            }
        }
    }
    // A label with its own background, on top of the picture.
    fill(&mut i, 40, 40, 40, 20, label);
    i
}

#[test]
fn an_area_that_is_left_out_is_in_no_number_and_hides_nothing_around_it() {
    let picture = Area { within: vec![shape(20.0, 20.0, 160.0, 100.0, 16.0)], except: vec![shape(40.0, 40.0, 40.0, 20.0, 0.0)] };
    let check = |b: &RgbaImage, ignore: &[Area]| {
        let a = card([210, 214, 220], true, [20, 20, 20]);
        let named = [("picture", Rect::new(20.0, 20.0, 160.0, 100.0)), ("label", Rect::new(40.0, 40.0, 40.0, 20.0)), ("middle", Rect::new(100.0, 70.0, 20.0, 20.0))]
            .map(|(id, rect)| NamedRegion { id: id.into(), rect });
        compare(&a, b, (info(&a), info(b)), &named, ignore, &Options::default()).0
    };
    let other = card([30, 120, 60], true, [20, 20, 20]);
    assert!(check(&other, &[]).color.over_threshold_percent > 35.0);
    let r = check(&other, std::slice::from_ref(&picture));
    assert_eq!((r.exact.different_pixels, r.color.max_delta_e, r.mismatch_region_total, r.edges.similarity), (0, 0.0, 0, 1.0));
    assert!(r.ssim > 0.9999, "{}", r.ssim);
    // 160 by 100 and its edge, less the corners and the label.
    assert!((36.0..40.0).contains(&r.ignored_percent), "{}", r.ignored_percent);
    assert_eq!(r.exact.total_pixels, (40000.0 * (1.0 - r.ignored_percent / 100.0)).round() as usize);
    // The label is still compared; what lies wholly in the area has no score.
    let of = |r: &Report, id: &str| r.regions.iter().find(|x| x.id == id).map(|x| (x.over_threshold_percent.round() as i32, x.ignored_percent.round() as i32));
    assert_eq!((of(&r, "middle"), of(&r, "label").map(|v| v.0)), (None, Some(0)));
    let r = check(&card([30, 120, 60], true, [200, 20, 20]), std::slice::from_ref(&picture));
    assert_eq!(of(&r, "label").map(|v| v.0), Some(100));
    // Square corners where the design has round ones still show.
    let r = check(&card([30, 120, 60], false, [20, 20, 20]), &[picture]);
    assert_eq!(r.mismatch_region_total, 4);
}

#[test]
fn shapes_have_the_outline_they_should() {
    let count = |s: Shape| ignore::mask(&[Area { within: vec![s], except: vec![] }], 100, 100).unwrap().iter().filter(|v| **v).count() as f64;
    // Each grows by one pixel on every side.
    assert_eq!(count(shape(10.0, 10.0, 40.0, 20.0, 0.0)), 42.0 * 22.0);
    let round = Shape { rect: Rect::new(10.0, 10.0, 60.0, 30.0), radii: [0.0; 4], ellipse: true };
    assert!((count(round) - std::f64::consts::PI * 31.0 * 16.0).abs() < 20.0);
    assert!(ignore::mask(&[Area { within: vec![], except: vec![] }], 10, 10).is_none());
    // A parent that clips takes its part away.
    let both = Area { within: vec![shape(0.0, 0.0, 50.0, 50.0, 0.0), shape(30.0, 0.0, 50.0, 100.0, 0.0)], except: vec![] };
    assert_eq!(ignore::mask(&[both], 100, 100).unwrap().iter().filter(|v| **v).count(), 22 * 51);
}

#[test]
fn a_sample_shows_the_shape_at_any_size() {
    let dir = std::env::temp_dir().join(format!("pixelforge-sample-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    // Dark on the left, light on the right, once small and once large.
    let path = dir.join("a.png");
    RgbaImage::from_fn(60, 40, |x, y| if (x < 5 && y < 10) || (20..40).contains(&x) { Rgba([0, 0, 0, 255]) } else { Rgba([255, 255, 255, 255]) }).save(&path).unwrap();
    let at = |id: &str, x: f64, y: f64, width: f64, height: f64| NamedRegion { id: id.into(), rect: Rect { x, y, width, height } };
    let got = sample(&path, &[at("small", 0.0, 0.0, 10.0, 10.0), at("large", 20.0, 0.0, 40.0, 40.0), at("outside", 60.0, 0.0, 10.0, 10.0), at("tiny", 0.0, 0.0, 1.0, 1.0)], 3, 2).unwrap();
    std::fs::remove_dir_all(&dir).unwrap();
    // The middle cell holds half of each.
    for g in &got[..2] {
        let g = g.as_ref().unwrap();
        assert!(g[0] == 0 && g[2] == 255 && (100..160).contains(&g[1]) && g[..3] == g[3..], "{g:?}");
    }
    assert_eq!(got[2], None);
    assert_eq!(got[3].as_ref().unwrap(), &vec![0; 6]);
}

#[test]
fn pictures_are_covered_alike_and_only_their_common_area_is_left_out() {
    let dir = std::env::temp_dir().join(format!("pixelforge-cover-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let draw = |name: &str, x: u32, c: [u8; 3]| {
        let mut i = canvas(200, 200);
        fill(&mut i, x, 40, 80, 60, c);
        fill(&mut i, 40, 140, 100, 20, [10, 10, 10]);
        let p = dir.join(name);
        i.save(&p).unwrap();
        p
    };
    let at = |x: f64| vec![Area { within: vec![shape(x, 40.0, 80.0, 60.0, 0.0)], except: vec![] }];
    let check = |b: &std::path::Path, x: f64| {
        let covers = Covers { reference: at(20.0), actual: at(x) };
        compare_files(&dir.join("a.png"), b, Some(&dir.join("out")), &[], &[], &covers, &Options::default()).unwrap()
    };
    draw("a.png", 20, [200, 30, 30]);

    // Other pictures in the same place: nothing differs, and nothing in them is taken for equal.
    let (r, art) = check(&draw("same.png", 20, [30, 30, 200]), 20.0);
    assert_eq!((r.exact.different_pixels, r.mismatch_region_total), (0, 0));
    assert_eq!(r.exact.total_pixels, 200 * 200 - 82 * 62);
    let both = art.unwrap().covered.unwrap();
    let [a, b] = [&both.reference, &both.actual].map(|p| load(std::path::Path::new(p)).unwrap().0);
    assert_eq!(a, b);
    assert_eq!(a.get_pixel(60, 70).0[..3], COVER);
    assert_eq!(a.get_pixel(60, 150).0[..3], [10, 10, 10]);

    // Off by a part of a pixel is no difference. Off by ten is one on either side, less the pixel that an outline may be off.
    assert_eq!(check(&draw("near.png", 20, [30, 30, 200]), 20.4).0.exact.different_pixels, 0);
    let (r, _) = check(&draw("moved.png", 30, [30, 30, 200]), 30.0);
    assert_eq!((r.exact.different_pixels, r.mismatch_region_total), (2 * 9 * 62, 2));

    // Without pictures, nothing is written or left out.
    let (r, art) = compare_files(&dir.join("a.png"), &dir.join("a.png"), Some(&dir.join("out")), &[], &[], &Covers::default(), &Options::default()).unwrap();
    assert!(r.ignored_percent == 0.0 && art.unwrap().covered.is_none());

    cover_file(&dir.join("a.png"), &at(20.0), &dir.join("one.png")).unwrap();
    assert_eq!(load(&dir.join("one.png")).unwrap().0.get_pixel(60, 70).0[..3], COVER);
    std::fs::remove_dir_all(&dir).unwrap();
}
