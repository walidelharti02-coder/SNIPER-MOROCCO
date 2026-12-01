// Vision-mode material patch. Every lit material in the world gets a "heat"
// value. In Thermal mode the material outputs its heat (+ a little albedo
// luminance) instead of colour — fog is bypassed, so heat signatures punch
// through sandstorms — and the post shader maps it to an iron-bow palette.
// In Night Vision, hot bodies get an IR boost before green phosphor grading.

import * as THREE from "three";

export const VISION_UNIFORMS = {
  uVision: { value: 0 },
};

export const VISION_INDEX = { optical: 0, thermal: 1, night: 2 } as const;

type Patchable = THREE.MeshStandardMaterial | THREE.MeshBasicMaterial | THREE.MeshPhysicalMaterial | THREE.MeshLambertMaterial;

/** attach a heat signature (0 cold … 1 body heat / hot engine) to a material */
export function withHeat<T extends Patchable>(mat: T, heat: number): T {
  const uHeat = { value: heat };
  mat.userData.uHeat = uHeat;
  const prev = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prev.call(mat, shader, renderer);
    shader.uniforms.uVision = VISION_UNIFORMS.uVision;
    shader.uniforms.uHeat = uHeat;
    shader.fragmentShader =
      "uniform float uVision;\nuniform float uHeat;\n" +
      shader.fragmentShader.replace(
        "#include <dithering_fragment>",
        /* glsl */ `#include <dithering_fragment>
        if (uVision > 0.5 && uVision < 1.5) {
          float lumT = dot(gl_FragColor.rgb, vec3(0.299, 0.587, 0.114));
          float hv = uHeat + clamp(lumT, 0.0, 1.0) * 0.32;
          gl_FragColor = vec4(hv, hv, hv, 1.0);
        } else if (uVision > 1.5) {
          gl_FragColor.rgb += vec3(uHeat * uHeat * 0.4);
        }`,
      );
  };
  const prevKey = mat.customProgramCacheKey.bind(mat);
  mat.customProgramCacheKey = () => `${prevKey()}|vision`;
  return mat;
}

export const setHeat = (mat: THREE.Material, heat: number) => {
  const u = mat.userData.uHeat as { value: number } | undefined;
  if (u) u.value = heat;
};
