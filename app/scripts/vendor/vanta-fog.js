// Vanta FOG with only the nine three.js classes it touches, so the bundle is a fraction of three.min.js.
// three is pinned to r134: Vanta 0.5.x is written against that release.
import { Camera, Color, Mesh, PlaneGeometry, Scene, ShaderMaterial, Vector2, Vector3, WebGLRenderer } from 'three';
import FOG from 'vanta/src/vanta.fog.js';

const THREE = { Camera, Color, Mesh, PlaneGeometry, Scene, ShaderMaterial, Vector2, Vector3, WebGLRenderer };
export default (options) => FOG({ ...options, THREE });
