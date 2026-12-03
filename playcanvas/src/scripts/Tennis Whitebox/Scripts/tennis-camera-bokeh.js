var TennisCameraBokeh = pc.createScript('tennisCameraBokeh');

TennisCameraBokeh.attributes.add('focusDistance', {
    type: 'number', default: 10, min: 0.1, step: 0.1,
    description: 'Distance from the gameplay camera to the centre of the focused area.'
});
TennisCameraBokeh.attributes.add('focusRange', {
    type: 'number', default: 13, min: 0.1, step: 0.1,
    description: 'Width of the focus range. Increase it to keep more of the court sharp.'
});
TennisCameraBokeh.attributes.add('blurRadius', {
    type: 'number', default: 5, min: 0, max: 10,
    description: 'Strength of the bokeh blur outside the focus range.'
});
TennisCameraBokeh.attributes.add('highQuality', {
    type: 'boolean', default: false,
    description: 'Use full-resolution scene input for smoother blur at a higher rendering cost.'
});

TennisCameraBokeh.attributes.add('nearBlur', {
    type: 'boolean', default: false, title: 'Foreground blur',
    description: 'Also blur objects closer to the camera than the focus range. Enable this if you want foreground blur as well as the distant blur.'
});
TennisCameraBokeh.attributes.add('sampling', {
    type: 'json',
    title: 'Bokeh sampling',
    description: 'Sample density for the defocused image. More samples make the blur smoother and increase GPU cost.',
    schema: [
        { name: 'rings', type: 'number', default: 5, min: 3, max: 8, precision: 0, step: 1, title: 'Blur rings', description: 'Number of sample rings around each pixel.' },
        { name: 'points', type: 'number', default: 7, min: 3, max: 8, precision: 0, step: 1, title: 'Samples per ring', description: 'Number of samples used to build each ring. Increase this if defocused edges look segmented.' }
    ]
});

TennisCameraBokeh.attributes.add('vignette', {
    type: 'json',
    title: 'Vignette',
    description: 'Soft edge darkening in the existing CameraFrame composition pass.',
    schema: [
        { name: 'intensity', type: 'number', title: 'Strength', default: 0.22, min: 0, max: 1, step: 0.01, description: 'Edge darkening strength. Set to zero to disable.' },
        { name: 'inner', type: 'number', title: 'Start radius', default: 0.64, min: 0, max: 3, step: 0.01, description: 'Distance from the center where the vignette starts.' },
        { name: 'outer', type: 'number', title: 'End radius', default: 1.18, min: 0, max: 3, step: 0.01, description: 'Distance from the center where the vignette reaches full strength.' },
        { name: 'curvature', type: 'number', title: 'Corner roundness', default: 0.65, min: 0.05, max: 2, step: 0.05, description: 'Shape of the edge falloff. A value of one gives a circular falloff.' }
    ]
});

TennisCameraBokeh.prototype.initialize = function () {
    const camera = this.entity.camera;
    if (!camera) return;
    this.frame = new pc.CameraFrame(this.app, camera);
    this.frame.rendering.toneMapping = camera.toneMapping;
    this.applyBokeh();
    this.on('attr', this.applyBokeh, this);
    this.on('state', enabled => {
        this.frame.enabled = enabled;
        if (enabled) this.applyBokeh();
    });
    this.once('destroy', () => {
        this.frame.destroy();
        this.frame = null;
    });
};

TennisCameraBokeh.prototype.applyBokeh = function () {
    const dof = this.frame.dof;
    dof.enabled = this.blurRadius > 0;
    dof.nearBlur = this.nearBlur;
    dof.focusDistance = this.focusDistance;
    dof.focusRange = this.focusRange;
    dof.blurRadius = this.blurRadius;
    dof.highQuality = this.highQuality;
    dof.blurRings = Math.round(this.sampling.rings);
    dof.blurRingPoints = Math.round(this.sampling.points);
    const vignette = this.frame.vignette;
    if (vignette) {
        const settings = this.vignette ?? {};
        vignette.intensity = settings.intensity ?? 0.22;
        vignette.inner = settings.inner ?? 0.64;
        vignette.outer = Math.max(vignette.inner + 0.001, settings.outer ?? 1.18);
        vignette.curvature = settings.curvature ?? 0.65;
    }
    this.frame.update();
};

