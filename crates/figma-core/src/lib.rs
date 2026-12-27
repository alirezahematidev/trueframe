//! Types shared by the design pipeline.
//!
//! [`raw`] mirrors the Figma REST API. Every struct there keeps fields it does not
//! know in `extra`, so a property Figma adds later is reported, never dropped.
//! [`schema`] is PixelForge's own versioned model, independent of any frontend framework.

pub mod raw;
pub mod schema;
