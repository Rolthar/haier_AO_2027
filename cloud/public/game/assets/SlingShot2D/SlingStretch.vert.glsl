uniform float stretchFactor;

#ifdef PIXELSNAP
uniform vec4 screen_size;
#endif

#ifdef SCREENSPACE
uniform float projectionFlipY;
#endif

vec4 getPosition() {
    dModelMatrix = getModelMatrix();
    vec3 localPos = getLocalPosition(vertex_position.xyz);

    #ifdef NINESLICED
    // outer and inner vertices are at the same position, scale both
    localPos.xz *= outerScale;

    // offset inner vertices inside
    // (original vertices must be in [-1;1] range)
    vec2 positiveUnitOffset = clamp(vertex_position.xz, vec2(0.0), vec2(1.0));
    vec2 negativeUnitOffset = clamp(-vertex_position.xz, vec2(0.0), vec2(1.0));
    localPos.xz += (-positiveUnitOffset * innerOffset.xy + negativeUnitOffset * innerOffset.zw) * vertex_texCoord0.xy;

    vTiledUv = (localPos.xz - outerScale + innerOffset.xy) * -0.5 + 1.0; // uv = local pos - inner corner

    localPos.xz *= -0.5; // move from -1;1 to -0.5;0.5
    localPos = localPos.xzy;
    #endif

    // Stretch the center section and move the lower end with it.
    if (localPos.y < 0.25 && localPos.y > -0.25) {
        localPos.y = (localPos.y - 0.25) * stretchFactor + 0.25;
    } else if (localPos.y < -0.25) {
        localPos.y += (-0.51 * stretchFactor + 0.51);
    }
    
    vec4 posW = dModelMatrix * vec4(localPos, 1.0);
    #ifdef SCREENSPACE
    posW.zw = vec2(0.0, 1.0);
    #endif
    dPositionW = posW.xyz;

    vec4 screenPos;
    #ifdef UV1LAYOUT
    screenPos = vec4(vertex_texCoord1.xy * 2.0 - 1.0, 0.5, 1);
    #ifdef WEBGPU
    screenPos.y *= -1.0;
    #endif
    #else
    #ifdef SCREENSPACE
    screenPos = posW;
    screenPos.y *= projectionFlipY;
    #else
    screenPos = matrix_viewProjection * posW;
    #endif

    #ifdef PIXELSNAP
    // snap vertex to a pixel boundary
    screenPos.xy = (screenPos.xy * 0.5) + 0.5;
    screenPos.xy *= screen_size.xy;
    screenPos.xy = floor(screenPos.xy);
    screenPos.xy *= screen_size.zw;
    screenPos.xy = (screenPos.xy * 2.0) - 1.0;
    #endif
    #endif

    return screenPos;
}

vec3 getWorldPosition() {
    return dPositionW;
}
