var TennisAmbientOcclusion = pc.createScript('tennisAmbientOcclusion');

TennisAmbientOcclusion.attributes.add('ambientOcclusion', {
    type: 'json',
    title: 'Ambient occlusion',
    schema: [
        { name: 'enabled', type: 'boolean', default: true, description: 'Darken near contacts using visible scene depth.' },
        { name: 'strength', type: 'number', default: 0.9, min: 0, max: 2, step: 0.05, description: 'Amount of contact darkening.' },
        { name: 'radius', type: 'number', default: 0.65, min: 0.05, max: 3, step: 0.05, description: 'Maximum reach of contact occlusion in world units.' },
        { name: 'bias', type: 'number', default: 0.015, min: 0.001, max: 0.1, step: 0.001, description: 'Surface offset that reduces self-shadowing.' },
        { name: 'softness', type: 'number', default: 1.5, min: 0, max: 4, step: 0.25, description: 'Mask blur radius in half-resolution texels. Zero uses bilinear upsampling only.' },
        { name: 'showMask', type: 'boolean', default: false, title: 'Preview AO mask', description: 'Show contact occlusion in grayscale when the custom shader is supported.' }
    ]
});

const tennisAoMaskGLSL = `
#include "screenDepthPS"
varying vec2 uv0;
uniform vec2 tennisAoDepthTexel;
// Image-space HBAO: find the highest occluding elevation along each
// screen-space direction relative to the reconstructed surface tangent.
uniform vec4 tennisAoSettings; // radius, strength, bias, mask preview
uniform vec3 tennisAoProjection; // inverse projection scale XY and far clip

vec3 tennisAoPosition(vec2 uv, float depth) {
    return vec3((uv * 2.0 - 1.0) * tennisAoProjection.xy * depth, -depth);
}

vec3 tennisAoNeighbor(vec2 uv) {
    vec2 clampedUV = clamp(uv, tennisAoDepthTexel * 0.5, 1.0 - tennisAoDepthTexel * 0.5);
    return tennisAoPosition(clampedUV, getLinearScreenDepth(clampedUV));
}

float tennisAoVisibility(vec2 uv) {
    float depth = getLinearScreenDepth(uv);
    if (depth <= 0.0 || depth >= tennisAoProjection.z * 0.999) return 1.0;

    vec3 center = tennisAoPosition(uv, depth);
    vec2 texel = tennisAoDepthTexel;
    vec3 left = center - tennisAoNeighbor(uv - vec2(texel.x, 0.0));
    vec3 right = tennisAoNeighbor(uv + vec2(texel.x, 0.0)) - center;
    vec3 down = center - tennisAoNeighbor(uv - vec2(0.0, texel.y));
    vec3 up = tennisAoNeighbor(uv + vec2(0.0, texel.y)) - center;
    // Prefer the neighbor on the same depth surface at silhouettes.
    vec3 dx = (abs(left.z) < abs(right.z) && uv.x >= texel.x) || uv.x > 1.0 - texel.x ? left : right;
    vec3 dy = (abs(down.z) < abs(up.z) && uv.y >= texel.y) || uv.y > 1.0 - texel.y ? down : up;
    vec3 normal = cross(dx, dy);
    float normalLength = length(normal);
    if (normalLength < 1e-10) return 1.0;
    normal /= normalLength;

    vec3 view = normalize(-center);
    if (dot(normal, view) < 0.0) normal = -normal;
    float facing = max(dot(normal, view), 0.025);
    float radius = tennisAoSettings.x;
    vec2 radiusUV = 0.5 * radius / (depth * tennisAoProjection.xy);
    float occlusion = 0.0;

    for (int direction = 0; direction < 6; ++direction) {
        float angle = float(direction) * 1.04719755 + 0.26179939;
        vec2 slice = vec2(cos(angle), sin(angle));
        vec3 across = vec3(slice, 0.0);
        across = normalize(across - dot(across, view) * view);

        vec2 reachUV = radiusUV * slice;
        vec2 availableUV = mix(uv, 1.0 - uv, step(vec2(0.0), reachUV));
        vec2 edgeFractions = availableUV / max(abs(reachUV), vec2(1e-6));
        float lastSample = min(1.0, min(edgeFractions.x, edgeFractions.y));
        float firstSample = max(0.06, 1.0 / length(reachUV / texel));
        if (firstSample > lastSample) continue;

        float slope = -dot(normal, across) / facing;
        float horizon = slope * inversesqrt(1.0 + slope * slope);
        // Keep a near-contact sample and distribute the rest across the visible
        // radius. Only the viewport limits how far the projected search reaches.
        for (int stepIndex = 0; stepIndex < 4; ++stepIndex) {
            float u = float(stepIndex) / 4.0;
            float sampleFraction = mix(firstSample, lastSample, u * u);
            vec2 sampleUV = uv + reachUV * sampleFraction;

            float sampleDepth = getLinearScreenDepth(clamp(sampleUV, texel * 0.5, 1.0 - texel * 0.5));
            if (sampleDepth <= 0.0 || sampleDepth >= tennisAoProjection.z * 0.999) continue;
            vec3 delta = tennisAoPosition(sampleUV, sampleDepth) - center;
            float distanceToSample = length(delta);
            if (distanceToSample >= radius || distanceToSample < 1e-5 ||
                dot(delta, normal) <= tennisAoSettings.z) continue;

            // sin(elevation) is the view-axis component of the unit sample vector.
            float elevation = dot(delta, view) / distanceToSample;
            if (elevation > horizon) {
                float falloff = 1.0 - smoothstep(radius * 0.25, radius, distanceToSample);
                occlusion += (elevation - horizon) * falloff;
                horizon = elevation;
            }
        }
    }

    return clamp(1.0 - tennisAoSettings.y * occlusion / 6.0, 0.15, 1.0);
}

void main() {
    gl_FragColor = vec4(vec3(tennisAoVisibility(uv0)), 1.0);
}
`;

const tennisAoComposeGLSL = `
uniform sampler2D tennisAoMask;
uniform vec4 tennisAoSettings;
uniform float tennisAoSoftness;

vec3 applyTennisAo(vec3 color, vec2 uv) {
    float visibility = texture2D(tennisAoMask, uv).r;
    if (tennisAoSoftness > 0.0) {
        float centerDepth = getLinearScreenDepth(uv);
        vec2 offset = tennisAoSoftness / vec2(textureSize(tennisAoMask, 0));
        float edgeWidth = max(tennisAoSettings.x * 0.15, centerDepth * 0.006);
        float weightSum = 2.0;
        visibility *= 2.0;
        for (int tap = 0; tap < 4; ++tap) {
            vec2 direction = tap < 2 ? vec2(1.0, 0.0) : vec2(0.0, 1.0);
            float side = tap % 2 == 0 ? -1.0 : 1.0;
            vec2 sampleUV = clamp(uv + direction * side * offset,
                sceneTextureSize.zw * 0.5, 1.0 - sceneTextureSize.zw * 0.5);
            float depthGap = abs(getLinearScreenDepth(sampleUV) - centerDepth);
            float weight = 1.0 - smoothstep(edgeWidth * 0.25, edgeWidth, depthGap);
            visibility += texture2D(tennisAoMask, sampleUV).r * weight;
            weightSum += weight;
        }
        visibility /= weightSum;
    }
    return tennisAoSettings.w > 0.5 ? vec3(visibility) : color * visibility;
}
`;

TennisAmbientOcclusion.prototype.postInitialize = function () {
    const bokeh = this.entity.script.tennisCameraBokeh;
    this.frame = bokeh?.frame;
    if (!this.frame) {
        const camera = this.entity.camera;
        if (!camera) return;
        this.frame = new pc.CameraFrame(this.app, camera);
        this.frame.rendering.toneMapping = camera.toneMapping;
        this.ownsFrame = true;
    }

    this.createAmbientOcclusion();
    this.refreshAmbientOcclusion();
    this.on('attr', this.refreshAmbientOcclusion, this);
    this.on('state', this.refreshAmbientOcclusion, this);
    this.once('destroy', () => {
        if (this.ownsFrame) {
            this.frame.destroy();
        } else if (bokeh.frame === this.frame) {
            if (this.aoEffect) this.frame.removeEffect(this.aoEffect);
            else if (this.usesBuiltinAo) this.frame.ssao.type = this.previousSsaoType;
            this.frame.update();
        }
        this.aoEffect?.destroy();
    });
};

TennisAmbientOcclusion.prototype.refreshAmbientOcclusion = function () {
    if (this.ownsFrame) this.frame.enabled = this.enabled;
    this.applyAmbientOcclusion();
    if (this.frame.enabled) this.frame.update();
};

TennisAmbientOcclusion.prototype.createAmbientOcclusion = function () {
    const device = this.app.graphicsDevice;
    if (device.isWebGPU || !pc.CameraFrameEffect || !this.frame.addEffect ||
        !pc.FRAMERESOURCE_DEPTH || !pc.RenderPassShaderQuad || !pc.ShaderUtils) return;

    this.aoProjection = new Float32Array(3);
    this.aoSettings = new Float32Array(4);
    this.updateAoProjection();
    this.aoEffect = new pc.CameraFrameEffect(device, 'tennisAo', {
        slot: pc.COMPOSESLOT_HDR,
        requires: [pc.FRAMERESOURCE_DEPTH],
        glsl: tennisAoComposeGLSL
    });
    this.aoEffect.createPasses = (resources, passes) => this.createAoMaskPass(resources.depth, passes);
    this.aoEffect.destroyPasses = () => this.destroyAoMaskPass();
    this.aoEffect.setUniform('tennisAoSettings', this.aoSettings);
    this.frame.addEffect(this.aoEffect);
};

TennisAmbientOcclusion.prototype.createAoMaskPass = function (depth, passes) {
    const device = this.app.graphicsDevice;
    const texture = new pc.Texture(device, {
        name: 'Tennis HBAO Mask',
        width: 1, height: 1, format: pc.PIXELFORMAT_RGBA8,
        minFilter: pc.FILTER_LINEAR, magFilter: pc.FILTER_LINEAR,
        addressU: pc.ADDRESS_CLAMP_TO_EDGE, addressV: pc.ADDRESS_CLAMP_TO_EDGE,
        mipmaps: false
    });
    this.aoTarget = new pc.RenderTarget({ colorBuffer: texture, depth: false });
    const pass = new pc.RenderPassShaderQuad(device);
    pass.name = 'Tennis HBAO Half Resolution';
    pass.shader = pc.ShaderUtils.createShader(device, {
        uniqueName: 'TennisHbaoHalfMask-' + depth.key,
        attributes: { aPosition: pc.SEMANTIC_POSITION },
        vertexChunk: 'quadVS',
        fragmentDefines: depth.defines,
        fragmentGLSL: tennisAoMaskGLSL
    });
    pass.init(this.aoTarget, { resizeSource: depth.texture, scaleX: 0.5, scaleY: 0.5 });

    const depthMap = device.scope.resolve('uSceneDepthMap');
    const texelUniform = device.scope.resolve('tennisAoDepthTexel');
    const cameraUniform = device.scope.resolve('camera_params');
    const projectionUniform = device.scope.resolve('tennisAoProjection');
    const settingsUniform = device.scope.resolve('tennisAoSettings');
    const texel = new Float32Array(2);
    const planes = new Float32Array(4);
    const camera = this.entity.camera;
    const draw = pass.execute.bind(pass);
    pass.execute = () => {
        this.updateAoProjection();
        texel[0] = 1 / depth.texture.width;
        texel[1] = 1 / depth.texture.height;
        planes[0] = 1 / camera.farClip;
        planes[1] = camera.farClip;
        planes[2] = camera.nearClip;
        planes[3] = camera.projection === pc.PROJECTION_ORTHOGRAPHIC ? 1 : 0;
        depthMap.setValue(depth.texture);
        texelUniform.setValue(texel);
        cameraUniform.setValue(planes);
        projectionUniform.setValue(this.aoProjection);
        settingsUniform.setValue(this.aoSettings);
        draw();
    };

    this.aoPass = pass;
    this.aoEffect.setUniform('tennisAoMask', texture);
    passes.postScene.push(pass);
};

TennisAmbientOcclusion.prototype.destroyAoMaskPass = function () {
    this.aoPass?.destroy();
    this.aoTarget?.destroyTextureBuffers();
    this.aoTarget?.destroy();
    this.aoPass = null;
    this.aoTarget = null;
};

TennisAmbientOcclusion.prototype.updateAoProjection = function () {
    const camera = this.entity.camera;
    const projection = camera.projectionMatrix.data;
    this.aoProjection[0] = 1 / projection[0];
    this.aoProjection[1] = 1 / projection[5];
    this.aoProjection[2] = camera.farClip;
};

TennisAmbientOcclusion.prototype.applyAmbientOcclusion = function () {
    const settings = this.ambientOcclusion ?? {};
    const strength = settings.strength ?? 0.9;
    const radius = settings.radius ?? 0.65;
    const enabled = this.enabled && settings.enabled !== false && strength > 0;
    if (this.aoEffect) {
        this.aoEffect.enabled = enabled;
        this.aoSettings.set([radius, strength, settings.bias ?? 0.015, settings.showMask ? 1 : 0]);
        this.aoEffect.setUniform('tennisAoSoftness', settings.softness ?? 1.5);
    } else if (this.frame.ssao && pc.SSAOTYPE_COMBINE !== undefined) {
        // Older CameraFrame versions can still provide their built-in SSAO.
        const ssao = this.frame.ssao;
        if (!this.usesBuiltinAo) {
            this.previousSsaoType = ssao.type;
            this.usesBuiltinAo = true;
        }
        ssao.type = enabled ? pc.SSAOTYPE_COMBINE : pc.SSAOTYPE_NONE;
        ssao.radius = radius;
        ssao.intensity = strength;
        ssao.samples = 12;
        ssao.scale = 0.5;
    }
};
