// Where product and generated visuals come from. 'local' lifts the product off its backdrop and has
// Builders composite it into a designed HyperFrames scene. A Higgsfield connector plugs in here later:
// implement prepareProduct (and later generateShot) for it and flip `available`.
import {cutoutProduct} from './cutout.mjs';

export const VISUAL_PROVIDERS = {
  local: {label: 'Built in (cutout + HyperFrames compositing)', available: true},
  higgsfield: {label: 'Higgsfield', available: false, note: 'Connector not set up yet'},
};

export async function prepareProduct(dir, src, provider = 'local') {
  const p = VISUAL_PROVIDERS[provider];
  if (!p?.available) throw new Error(`${p?.label ?? provider} is not connected yet; use the built-in provider`);
  return cutoutProduct(dir, src);
}

// Rules every designer gets when a product is in the brief: the product lives in the scene, it is not pasted on it.
export const PRODUCT_RULES = `Product shots: the product must look like it is physically in the scene, never a photo pasted on a backdrop.
- Use the transparent cutout (…-cutout.png) when there is one; never show the original photo's rectangle, border or studio backdrop.
- Give it a world: a surface it rests on or a space it floats in that fits what it is (kitchen counter, desk, water, sand, light studio sweep), drawn with gradients/SVG, with foreground and background layers for depth.
- Ground it: a soft contact shadow right under it plus a longer cast shadow away from the light; reflections on glossy floors (a flipped, faded copy).
- Light it like the scene: tint and grade it with CSS filter (brightness/contrast/saturate/hue-rotate) to match the scene, add a rim glow on the light side and a little light wrap; never leave it flatter or brighter than everything around it.
- Move it physically: camera push-in, slight 3D rotation with perspective, settle with a spring, parallax between layers; never a static centered sticker.
- Let the scene interact with it: elements pass in front of and behind it, light sweeps across it, text sits in the space it leaves.
- Over real footage: put it on a real surface in the shot, match the footage's colour and grain, scale it to the scene, add its shadow and follow the camera's movement.
- Keep its proportions (objectFit contain inside its own box) and never redraw its label or logo.`;
