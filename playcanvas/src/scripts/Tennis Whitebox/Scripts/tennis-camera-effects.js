var TennisCameraEffects = pc.createScript('tennisCameraEffects');

TennisCameraEffects.attributes.add('framing', {
    "type": "json",
    "title": "Camera framing",
    "schema": [
        {
            "name": "base",
            "title": "Base vertical FOV (°)",
            "type": "number",
            "default": 42,
            "min": 10,
            "max": 150,
            "description": "Base vertical FOV before portrait widening and impact zoom."
        },
        {
            "name": "max",
            "title": "Maximum vertical FOV (°)",
            "type": "number",
            "default": 75,
            "min": 10,
            "max": 160,
            "description": "Upper limit for vertical FOV after portrait widening."
        },
        {
            "name": "portrait",
            "title": "Portrait widening factor",
            "type": "number",
            "default": 65,
            "min": 0,
            "description": "How much the gameplay FOV widens in narrow viewports."
        },
        {
            "name": "pullZoom",
            "title": "Full-power hit FOV reduction (%)",
            "type": "number",
            "default": 30,
            "min": 0,
            "max": 70,
            "description": "Percentage reduction in FOV on a full-power hit."
        },
        {
            "name": "zoomReturn",
            "title": "FOV recovery (s)",
            "type": "number",
            "default": 0.2,
            "min": 0.01,
            "description": "Time for the gameplay FOV to return after an impact."
        }
    ],
    "description": "Gameplay camera framing and the FOV pulse on a confirmed hit."
});

TennisCameraEffects.attributes.add('cameras', {
    "type": "json",
    "title": "Camera and attract references",
    "description": "Scene references for gameplay and the title shot.",
    "schema": [
        {
            "name": "viewCamera",
            "type": "entity",
            "description": "Camera used during practice and timed play."
        },
        {
            "name": "attractCamera",
            "type": "entity",
            "title": "Attract camera",
            "description": "Camera for the title screen racket close-up."
        },
        {
            "name": "attractBall",
            "type": "entity",
            "title": "Display tennis ball",
            "description": "Display ball visible on the title screen."
        }
    ]
});

TennisCameraEffects.attributes.add('impactShake', {
    "type": "json",
    "title": "Impact shake",
    "description": "Camera position response on valid racket contact.",
    "schema": [
        {
            "name": "shakeStrength",
            "type": "number",
            "default": 0.075,
            "min": 0,
            "title": "Hit shake distance (m)",
            "description": "Maximum positional shake at full hit power, in world units."
        },
        {
            "name": "shakeDuration",
            "type": "number",
            "default": 0.19,
            "min": 0,
            "title": "Hit shake duration (s)",
            "description": "Time for the impact shake to decay."
        }
    ]
});

Object.assign(TennisCameraEffects.prototype, {
    // Decay the positional shake after a confirmed hit.
    updateImpactShake(dt) {
        const game = this.game;
        if (game.shakeLeft <= 0) return;
        game.shakeLeft = Math.max(0, game.shakeLeft - dt);
        const age = game.shakeDuration - game.shakeLeft;
        const amplitude = game.shakeStrength * (0.5 + game.hitPower * 0.5) * game.shakeLeft / game.shakeDuration;
        game.viewCamera.setLocalPosition(game.cameraRest.x + amplitude * Math.sin(age * 104),
            game.cameraRest.y + amplitude * Math.sin(age * 133), game.cameraRest.z);
    },

    // Update portrait framing and decay the contact zoom.
    updateHitFov(dt, aspect) {
        const game = this.game;
        const framing = game.framing;
        const base = pc.math.clamp(framing.base + (0.9 - aspect) * framing.portrait, framing.base, Math.max(framing.base, framing.max));
        game.zoomReleaseAge += dt;
        const recovery = pc.math.smoothstep(0, Math.max(0.01, framing.zoomReturn), game.zoomReleaseAge);
        game.zoomPower = game.zoomReleasePower * (1 - recovery);
        game.camera.fov = base * (1 - game.zoomPower * framing.pullZoom / 100);
    }
});
