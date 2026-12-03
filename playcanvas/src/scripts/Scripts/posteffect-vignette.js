(function () {
    class VignetteEffect extends pc.PostEffect {
        constructor(device) {
            super(device);
            this.shader = pc.ShaderUtils.createShader(device, {
                uniqueName: 'CricketVignette',
                attributes: { aPosition: pc.SEMANTIC_POSITION },
                vertexGLSL: pc.PostEffect.quadVertexShader,
                fragmentGLSL: `
                    uniform sampler2D uColorBuffer;
                    uniform float uDarkness;
                    uniform float uOffset;
                    varying vec2 vUv0;

                    void main(void) {
                        vec4 texel = texture2D(uColorBuffer, vUv0);
                        vec2 uv = (vUv0 - vec2(0.5)) * uOffset;
                        vec3 color = mix(texel.rgb, vec3(1.0 - uDarkness), dot(uv, uv));
                        gl_FragColor = vec4(color, texel.a);
                    }
                `
            });
            this.offset = 1;
            this.darkness = 1;
        }

        render(inputTarget, outputTarget, rect) {
            const scope = this.device.scope;
            scope.resolve('uColorBuffer').setValue(inputTarget.colorBuffer);
            scope.resolve('uOffset').setValue(this.offset);
            scope.resolve('uDarkness').setValue(this.darkness);
            this.drawQuad(outputTarget, this.shader, rect);
        }
    }

    pc.VignetteEffect = VignetteEffect;
})();

var Vignette = pc.createScript('vignette');

Vignette.attributes.add('offset', {
    type: 'number',
    default: 1,
    min: 0,
    precision: 5,
    title: 'Offset'
});

Vignette.attributes.add('darkness', {
    type: 'number',
    default: 1,
    precision: 5,
    title: 'Darkness'
});

// initialize code called once per entity
Vignette.prototype.initialize = function() {
    this.effect = new pc.VignetteEffect(this.app.graphicsDevice);
    this.effect.offset = this.offset;
    this.effect.darkness = this.darkness;

    this.on('attr', function (name, value) {
        this.effect[name] = value;
    }, this);

    var queue = this.entity.camera.postEffects;
    queue.addEffect(this.effect);

    this.on('state', function (enabled) {
        if (enabled) {
            queue.addEffect(this.effect);
        } else {
            queue.removeEffect(this.effect);
        }
    });

    this.on('destroy', function () {
        queue.removeEffect(this.effect);
    });
};