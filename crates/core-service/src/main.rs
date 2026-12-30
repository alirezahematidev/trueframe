//! `pixelforge-core`: newline-delimited JSON over stdio.
//!
//! Request `{"id", "method", "params"}`; response `{"id", "result"}` or
//! `{"id", "error": {"code", "message"}}`. Graphs stay in memory between calls, so a
//! large document is parsed once. Large inputs are passed as file paths.

use design_graph::{Filter, Graph};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::io::{BufRead, Write};
use std::path::PathBuf;
use visual_diff::{compare_files, cover_file, load, sample, Area, Covers, NamedRegion, Options};

struct Failure { code: &'static str, message: String }
type Outcome = Result<Value, Failure>;

fn fail(code: &'static str) -> impl Fn(&dyn std::fmt::Display) -> Failure {
    move |e| Failure { code, message: e.to_string() }
}
fn params<T: DeserializeOwned>(v: Value) -> Result<T, Failure> {
    serde_json::from_value(v).map_err(|e| fail("invalid_params")(&e))
}
fn out<T: Serialize, E: std::fmt::Display>(r: Result<T, E>) -> Outcome {
    let v = r.map_err(|e| fail("graph_error")(&e))?;
    serde_json::to_value(v).map_err(|e| fail("internal")(&e))
}
fn read_json(p: &PathBuf) -> Result<Value, Failure> {
    let bytes = std::fs::read(p).map_err(|e| Failure { code: "io_error", message: format!("{}: {e}", p.display()) })?;
    serde_json::from_slice(&bytes).map_err(|e| Failure { code: "bad_json", message: format!("{}: {e}", p.display()) })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Build { graph_id: String, response_path: PathBuf, variables_path: Option<PathBuf> }

fn page_limit() -> usize { 100 }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Tree { root: String, #[serde(default = "page_limit")] depth: usize, #[serde(default)] offset: usize, #[serde(default = "page_limit")] limit: usize }
#[derive(Deserialize)]
struct Query { #[serde(default)] filter: Filter, #[serde(default)] offset: usize, #[serde(default = "page_limit")] limit: usize }
#[derive(Deserialize)]
struct ById { id: String, #[serde(default)] raw: bool }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Repeated { root: String, min_count: usize, min_nodes: usize }
#[derive(Deserialize)]
struct Ids { ids: Vec<String> }
#[derive(Deserialize)]
struct Pair { a: String, b: String }
#[derive(Deserialize)]
struct At { root: String, x: f64, y: f64 }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Compare {
    reference: PathBuf, actual: PathBuf, out_dir: Option<PathBuf>,
    #[serde(default)] regions: Vec<NamedRegion>, #[serde(default)] ignore: Vec<Area>, #[serde(default)] covers: Covers, #[serde(default)] options: Options,
}
#[derive(Deserialize)]
struct ImagePath { path: PathBuf }
#[derive(Deserialize)]
struct Cover { path: PathBuf, areas: Vec<Area>, out: PathBuf }
#[derive(Deserialize)]
struct Sample { path: PathBuf, regions: Vec<NamedRegion>, columns: u32, rows: u32 }

#[derive(Default)]
struct Service { graphs: HashMap<String, Graph> }

impl Service {
    fn handle(&mut self, method: &str, mut p: Value) -> Outcome {
        match method {
            "ping" => Ok(json!({"version": env!("CARGO_PKG_VERSION"), "schemaVersion": figma_core::schema::SCHEMA_VERSION})),
            "image.info" => load(&params::<ImagePath>(p)?.path).map_err(|e| fail("image_error")(&e)).and_then(|(_, i)| out::<_, String>(Ok(i))),
            "image.sample" => { let s: Sample = params(p)?; sample(&s.path, &s.regions, s.columns, s.rows).map_err(|e| fail("image_error")(&e)).and_then(|v| out::<_, String>(Ok(v))) }
            "image.cover" => { let c: Cover = params(p)?; cover_file(&c.path, &c.areas, &c.out).map_err(|e| fail("image_error")(&e))?; Ok(json!({"path": c.out})) }
            "image.compare" => {
                let c: Compare = params(p)?;
                let (report, artifacts) = compare_files(&c.reference, &c.actual, c.out_dir.as_deref(), &c.regions, &c.ignore, &c.covers, &c.options)
                    .map_err(|e| fail("image_error")(&e))?;
                Ok(json!({"report": report, "artifacts": artifacts}))
            }
            "graph.build" => {
                let b: Build = params(p)?;
                let vars = b.variables_path.as_ref().map(read_json).transpose()?;
                let g = Graph::build(read_json(&b.response_path)?, vars).map_err(|e| fail("graph_error")(&e))?;
                let s = g.summary();
                self.graphs.insert(b.graph_id, g);
                Ok(s)
            }
            _ => {
                let id = p.as_object_mut().and_then(|o| o.remove("graphId"))
                    .and_then(|v| v.as_str().map(String::from))
                    .ok_or(Failure { code: "invalid_params", message: format!("`{method}` needs a graphId") })?;
                if method == "graph.drop" {
                    return Ok(json!(self.graphs.remove(&id).is_some()));
                }
                let g = self.graphs.get(&id).ok_or(Failure { code: "unknown_graph", message: format!("graph {id} is not loaded") })?;
                Self::graph(g, method, p)
            }
        }
    }

    fn graph(g: &Graph, method: &str, p: Value) -> Outcome {
        match method {
            "graph.summary" => Ok(g.summary()),
            "graph.tree" => { let t: Tree = params(p)?; out(g.tree(&t.root, t.depth, t.offset, t.limit)) }
            "graph.query" => { let q: Query = params(p)?; out(g.query(&q.filter, q.offset, q.limit)) }
            "graph.node" => {
                let q: ById = params(p)?;
                let n = g.get(&q.id).map_err(|e| fail("graph_error")(&e))?;
                let mut v = out::<_, String>(Ok(n))?;
                if q.raw { v["raw"] = n.raw.clone(); }
                Ok(v)
            }
            "graph.css" => out(g.css(&params::<ById>(p)?.id)),
            "graph.regions" => out(g.regions(&params::<ById>(p)?.id)),
            "graph.nodesAt" => { let q: At = params(p)?; out(g.nodes_at(&q.root, q.x, q.y)) }
            "graph.repeated" => { let q: Repeated = params(p)?; out(g.repeated_structures(&q.root, q.min_count, q.min_nodes)) }
            "graph.tokens" => out(g.tokens_report(&params::<ById>(p)?.id)),
            "graph.behaviour" => out(g.behaviour(&params::<ById>(p)?.id)),
            "graph.assets" => out(g.assets(&params::<ById>(p)?.id)),
            "graph.compare" => { let q: Pair = params(p)?; out(g.compare(&q.a, &q.b)) }
            "graph.commonAncestor" => {
                let q: Ids = params(p)?;
                out(g.nearest_common_ancestor(&q.ids).map(|n| n.map(|n| g.row(n))))
            }
            _ => Err(Failure { code: "unknown_method", message: format!("unknown method {method}") }),
        }
    }
}

#[derive(Deserialize)]
struct Request { id: Value, method: String, #[serde(default)] params: Value }

fn main() {
    let mut service = Service::default();
    let mut stdout = std::io::stdout().lock();
    for line in std::io::stdin().lock().lines() {
        let Ok(line) = line else { break };
        if line.trim().is_empty() { continue; }
        let reply = match serde_json::from_str::<Request>(&line) {
            Err(e) => json!({"id": null, "error": {"code": "bad_request", "message": e.to_string()}}),
            Ok(r) => {
                // A bug in one request must not lose the graphs already loaded.
                let run = std::panic::AssertUnwindSafe(|| service.handle(&r.method, r.params));
                match std::panic::catch_unwind(run) {
                    Ok(Ok(v)) => json!({"id": r.id, "result": v}),
                    Ok(Err(f)) => json!({"id": r.id, "error": {"code": f.code, "message": f.message}}),
                    Err(_) => json!({"id": r.id, "error": {"code": "internal", "message": format!("{} panicked; see stderr", r.method)}}),
                }
            }
        };
        if writeln!(stdout, "{reply}").and_then(|_| stdout.flush()).is_err() { break; }
    }
}
