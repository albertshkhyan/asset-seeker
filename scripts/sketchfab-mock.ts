/**
 * A local stand-in for the Sketchfab Data API v3, used by the smoke test so it never touches a real account.
 * Shapes follow live responses from api.sketchfab.com (Dec 2026): search results carry a license label and
 * archive sizes, and the download endpoint returns short-lived signed links per format.
 */
import http from "node:http";
import type { AddressInfo } from "node:net";
import { Document, NodeIO } from "@gltf-transform/core";

export const SKETCHFAB_MOCK_KEY = "sketchfab-smoke-token";
export const COIN_UID = "0123456789abcdef0123456789abcdef";
const STORE_UID = "11111111111111111111111111111111";
const ADULT_UID = "22222222222222222222222222222222";

export interface SketchfabMock {
  base: string;
  requests: { path: string; params: Record<string, string>; authorization?: string }[];
  close(): Promise<void>;
}

/** A tiny GLB: three separate one-triangle "coins", and one animation clip when asked for. */
export async function makeCoinGlb(animated = false): Promise<Uint8Array> {
  const doc = new Document();
  const buffer = doc.createBuffer();
  const positions = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0, 0, 0, 1, 0, 0, 0, 0, 1])).setBuffer(buffer);
  const scene = doc.createScene("Scene");
  let last;
  for (let index = 0; index < 3; index += 1) {
    const mesh = doc.createMesh(`Coin_${index}`).addPrimitive(doc.createPrimitive().setAttribute("POSITION", positions));
    last = doc.createNode(`Coin_${index}`).setMesh(mesh).setTranslation([0, index * 0.1, 0]);
    scene.addChild(last);
  }
  if (animated && last) {
    const input = doc.createAccessor().setType("SCALAR").setArray(new Float32Array([0, 1])).setBuffer(buffer);
    const output = doc.createAccessor().setType("VEC3").setArray(new Float32Array([0, 0, 0, 0, 1, 0])).setBuffer(buffer);
    const sampler = doc.createAnimationSampler().setInput(input).setOutput(output).setInterpolation("LINEAR");
    const channel = doc.createAnimationChannel().setTargetNode(last).setTargetPath("translation").setSampler(sampler);
    doc.createAnimation("Walking_A").addSampler(sampler).addChannel(channel);
  }
  return new NodeIO().writeBinary(doc);
}

export async function startSketchfabMock(): Promise<SketchfabMock> {
  const glb = await makeCoinGlb();
  const requests: SketchfabMock["requests"] = [];
  let base = "";
  const model = (uid: string, name: string, label: string, extra: Record<string, unknown> = {}) => ({
    uid,
    name,
    description: `${name}, made for the smoke test.`,
    viewerUrl: `https://sketchfab.com/3d-models/none-${uid}`,
    isDownloadable: true,
    isAgeRestricted: false,
    animationCount: 0,
    faceCount: 3,
    vertexCount: 9,
    likeCount: 4,
    tags: [{ name: "coin", slug: "coin" }, { name: "stack", slug: "stack" }, { name: "gold", slug: "gold" }],
    categories: [{ name: "Art & Abstract" }],
    thumbnails: { images: [{ url: `${base}/thumb/${uid}.jpeg`, width: 720, height: 405 }] },
    user: { username: "smokeartist", displayName: "Smoke Artist", profileUrl: "https://sketchfab.com/smokeartist" },
    license: { uid: "322a749bcfa841b29dff1e8a1bb74b0b", label },
    archives: { glb: { size: glb.length }, gltf: { size: 900 }, source: { size: 1200 }, usdz: { size: 800 } },
    ...extra
  });

  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? "/", base);
    const json = (status: number, body: unknown) => {
      res.writeHead(status, { "Content-Type": "application/json" });
      res.end(JSON.stringify(body));
    };
    if (url.pathname.startsWith("/files/")) {
      res.writeHead(200, { "Content-Type": "model/gltf-binary", "Content-Length": glb.length });
      res.end(glb);
      return;
    }
    requests.push({ path: url.pathname, params: Object.fromEntries(url.searchParams), authorization: req.headers.authorization });
    const models = [
      model(COIN_UID, "Stack of gold coins", "CC Attribution"),
      model(STORE_UID, "Store coin stack", "Standard"),
      model(ADULT_UID, "Restricted coin stack", "CC Attribution", { isAgeRestricted: true })
    ];
    if (url.pathname === "/v3/search") return json(200, { results: models, next: null });
    const download = url.pathname.match(/^\/v3\/models\/([0-9a-f]{32})\/download$/);
    if (download) {
      if (req.headers.authorization !== `Token ${SKETCHFAB_MOCK_KEY}`) return json(401, { detail: "Authentication credentials were not provided." });
      const link = (name: string, size: number) => ({ url: `${base}/files/${download[1]}/${name}?X-Amz-Signature=smoke-signature&X-Amz-Expires=300`, size, expires: 300 });
      return json(200, { glb: link("model.glb", glb.length), gltf: link("model.zip", 900), source: link("source.zip", 1200), usdz: link("model.usdz", 800) });
    }
    const one = url.pathname.match(/^\/v3\/models\/([0-9a-f]{32})$/);
    const found = one && models.find(candidate => candidate.uid === one[1]);
    if (found) return json(200, found);
    json(404, { detail: "Not found." });
  });

  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, requests, close: () => new Promise<void>(resolve => server.close(() => resolve())) };
}
