var TennisBallPlay = pc.createScript('tennisBallPlay');

TennisBallPlay.attributes.add('eventNames', {
    "type": "json",
    "title": "Serve and shot events",
    "description": "Names sent to app.fire. Listeners should subscribe to the configured string on the PlayCanvas application.",
    "schema": [
        {
            "name": "serveStart",
            "title": "Serve started",
            "type": "string",
            "default": "tennis:serve:start",
            "description": "Fires when the inter-serve delay expires and the incoming ball becomes visible at the chosen origin. The listener receives serveNumber (one-based within the current phase), goldTargetIndex, practicing, and origin (a world-space Vec3 copy)."
        },
        {
            "name": "shotHit",
            "title": "Racket contact",
            "type": "string",
            "default": "tennis:shot:hit",
            "description": "Fires once when the swipe meets the speed, timing, and screen-space hitbox checks. The return has just begun. targetIndex is the initial aim and can change with follow-through. The shot resolved event reports the final lane. The listener receives power from 0 to 1, targetIndex, goldTargetIndex, practicing, and position (a world-space Vec3 copy)."
        },
        {
            "name": "shotResolved",
            "title": "Shot resolved",
            "type": "string",
            "default": "tennis:shot:resolved",
            "description": "Fires when a return reaches its lane, a weak bounce lands, or a missed ball leaves the screen. A new serve may already be in flight when a miss resolves. The listener receives outcome (targetHit, wrongTarget, weakHit, or miss), targetIndex (null for a miss or weak hit), goldTargetIndex, practicing, points, score, and hits. Practice awards zero points. Timed scores and hit counts already include the result. Returned shots also include multiplier (used on the shot) and rallyReturns (updated streak)."
        },
        {
            "name": "roundStart",
            "title": "Timed round started",
            "type": "string",
            "default": "tennis:round:start",
            "description": "Fires after the three-second start countdown following a successful practice return. Comes after the practice shot resolved event and before the first timed serve is queued. The listener receives one object with seconds, the starting round time."
        },
        {
            "name": "slowServeStart",
            "title": "Slow serve started",
            "type": "string",
            "default": "tennis:serve:slow",
            "description": "Fires at launch of a slow timed serve after speed variation begins. Fires after Serve started and sends the same payload, including speedClass: slow, speedMultiplier, and travelTime in seconds."
        },
        {
            "name": "fastServeStart",
            "title": "Fast serve started",
            "type": "string",
            "default": "tennis:serve:fast",
            "description": "Fires at launch of a fast timed serve after speed variation begins. Fires after Serve started and sends the same payload, including speedClass: fast, speedMultiplier, and travelTime in seconds."
        },
        {
            "name": "serveBounce",
            "title": "Serve bounced",
            "type": "string",
            "default": "tennis:serve:bounce",
            "description": "Fires once at the low point of each incoming serve, including overlapping serves. Receives serveNumber, practicing, and position as a world-space Vec3. Use for a court bounce sound."
        },
        {
            "name": "weakContact",
            "title": "Weak racket contact",
            "type": "string",
            "default": "tennis:shot:weak",
            "description": "Fires as soon as the racket reaches the ball within the hit window below minimum swipe speed. Receives normalized power, practicing, and position. Use for a softer racket sound."
        },
        {
            "name": "pointsAwarded",
            "title": "Points awarded",
            "type": "string",
            "default": "tennis:score:points",
            "description": "Fires after a timed return hits the gold target and awards positive points. Receives points, score, hits, multiplier, rallyReturns, targetIndex, and position. Practice never fires this cue."
        },
        {
            "name": "wrongTarget",
            "title": "Wrong target",
            "type": "string",
            "default": "tennis:shot:wrong-target",
            "description": "Fires when the outgoing ball reaches a target other than gold. The rally has already reset. Receives targetIndex, goldTargetIndex, practicing, and position."
        },
        {
            "name": "missed",
            "title": "Ball missed",
            "type": "string",
            "default": "tennis:shot:miss",
            "description": "Fires when an unhit ball leaves the viewport and is removed. Receives practicing, goldTargetIndex, and the last simulated world position. Another serve may already be on screen."
        },
        {
            "name": "practiceTargetHit",
            "type": "string",
            "title": "Practice target hit",
            "default": "tennis:practice:target-hit",
            "description": "Fires when a practice return reaches the gold target, before the timed round begins. Receives targetIndex, position, and points (always zero). Use for practice success audio."
        }
    ]
});

TennisBallPlay.attributes.add('serve', {
    "type": "json",
    "title": "Serve and timing",
    "schema": [
        {
            "name": "window",
            "title": "Early / late allowance (s)",
            "type": "number",
            "default": 0.24,
            "min": 0.01,
            "description": "Seconds of allowance on each side of the nominal contact time."
        },
        {
            "name": "interval",
            "title": "First / next serve delay (s)",
            "type": "number",
            "default": 0.42,
            "min": 0,
            "description": "Delay before the first serve and after a successful return."
        },
        {
            "name": "earlyDelay",
            "title": "Mistimed shot delay (s)",
            "type": "number",
            "default": 0.65,
            "min": 0,
            "description": "Reserved for mistimed shot delay. The current swipe path uses the miss delay."
        },
        {
            "name": "missDelay",
            "title": "Missed ball delay (s)",
            "type": "number",
            "default": 0.48,
            "min": 0,
            "description": "Delay before the next serve after a weak hit or wrong target."
        },
        {
            "name": "overlapDelay",
            "title": "Next serve after a miss (s)",
            "type": "number",
            "default": 0.1,
            "min": 0,
            "description": "Time from retiring an unhit ball to launching the next serve. The old ball keeps moving until it leaves the screen. Lower values increase overlap."
        },
        {
            "name": "lateralVariation",
            "title": "Serve X variation (m)",
            "type": "number",
            "default": 0.8,
            "min": 0,
            "description": "Maximum random distance left or right of Ball contact for each timed serve. The bounce shifts along the same path. Practice uses the marker directly."
        }
    ],
    "description": "Incoming flight, contact timing, and delays between deliveries."
});

TennisBallPlay.attributes.add('shot', {
    "type": "json",
    "title": "Aim and return flight",
    "schema": [
        {
            "name": "targetPadding",
            "title": "Target aim padding (screen heights)",
            "type": "number",
            "default": 0.008,
            "min": 0,
            "max": 0.06,
            "description": "Extra screen-space space around each target for the projected swipe ray. Zero uses the projected target bounds directly."
        },
        {
            "name": "weakTime",
            "title": "Low-power flight (s)",
            "type": "number",
            "default": 0.73,
            "min": 0.05,
            "description": "Return flight duration at minimum swipe power."
        },
        {
            "name": "strongTime",
            "title": "Full-power flight (s)",
            "type": "number",
            "default": 0.42,
            "min": 0.05,
            "description": "Return flight duration at full swipe power."
        },
        {
            "name": "arc",
            "title": "Return arc height (m)",
            "type": "number",
            "default": 2.05,
            "min": 0,
            "description": "Maximum vertical lift added to the return path."
        },
        {
            "name": "swing",
            "title": "Racket swing duration (s)",
            "type": "number",
            "default": 0.32,
            "min": 0.05,
            "description": "Controls the easing time as the racket returns to its rest pose."
        }
    ],
    "description": "Lane selection, outgoing ball flight, and racket recovery."
});

TennisBallPlay.attributes.add('serveMarkers', {
    "type": "json",
    "title": "Serve positions",
    "description": "Move the scene markers to change incoming paths.",
    "schema": [
        {
            "name": "serveOrigins",
            "type": "entity",
            "array": true,
            "title": "Serve origins",
            "description": "Markers chosen at random for each new serve. Their XYZ positions set the start of the flight."
        },
        {
            "name": "contactMarker",
            "type": "entity",
            "description": "Shared receive point for all incoming serves."
        }
    ]
});

TennisBallPlay.attributes.add('ballVisuals', {
    "type": "json",
    "title": "Ball visuals",
    "description": "Scene references for the ball, court shadow, and timing outline.",
    "schema": [
        {
            "name": "ball",
            "type": "entity",
            "description": "Moving gameplay ball entity."
        },
        {
            "name": "ballShadow",
            "type": "entity",
            "description": "Court shadow that follows the gameplay ball."
        },
        {
            "name": "timingOutline",
            "type": "entity",
            "title": "Hit window outline",
            "description": "Ball child enabled while a hit can register."
        },
        {
            "name": "readyBall",
            "type": "asset",
            "assetType": "material",
            "description": "Material reference cached by the manager. The outline entity supplies the visible hit cue."
        }
    ]
});

TennisBallPlay.attributes.add('incomingTrail', {
    type: 'json',
    title: 'Incoming ball trail',
    description: 'Draws a fading path behind serves until the ball is hit or missed.',
    schema: [
        { name: 'width', type: 'number', default: 6, min: 0, max: 30, title: 'Width (CSS pixels)', description: 'Width at the ball end. Set to zero to hide the trail.' },
        { name: 'lifetime', type: 'number', default: 0.22, min: 0.03, max: 1, title: 'Fade time (s)', description: 'How long each point along the incoming flight remains visible.' },
        { name: 'colour', type: 'rgb', default: [0.86, 0.97, 1], title: 'Normal trail colour', description: 'Tint used for standard-speed serves, including practice.' },
        { name: 'slowColour', type: 'rgb', default: [0.25, 0.59, 1], title: 'Slow trail colour', description: 'Tint used for serves classified as slow by the speed ramp.' },
        { name: 'fastColour', type: 'rgb', default: [1, 0.24, 0.23], title: 'Fast trail colour', description: 'Tint used for serves classified as fast by the speed ramp.' },
        { name: 'opacity', type: 'number', default: 0.65, min: 0, max: 1, title: 'Opacity', description: 'Opacity of the newest part of the trail, before it fades.' }
    ]
});

TennisBallPlay.attributes.add('serveSpeed', {
    type: 'json',
    title: 'Serve speed ramp',
    description: 'After the ramp starts, Fast serve share controls the chance of a fast serve. Speed variation increases as time runs down.',
    schema: [
        { name: 'normalTravelTime', type: 'number', default: 1.5, min: 0.1, step: 0.05, precision: 2, title: 'Normal serve travel time (s)', description: 'Seconds from launch to the contact point at normal speed. Lower values make every serve faster. Slow and fast multipliers are relative to this time.' },
        { name: 'rampStart', type: 'number', default: 0.3333333333333333, min: 0, max: 1, title: 'Ramp starts (round fraction)', description: 'Fraction of the round elapsed before speed variation starts. One third means 10 seconds into a 30-second round. Set to 1 to disable variation.' },
        { name: 'fastShare', type: 'number', default: 50, min: 0, max: 100, precision: 0, step: 1, title: 'Fast serve share (%)', description: 'Chance of a fast serve after the ramp starts. The rest are slow. Zero is all slow, 50 is an even mix, and 100 is all fast.' }
    ]
});

TennisBallPlay.attributes.add('slowServeSpeed', {
    "type": "json",
    "title": "Serve speed ramp · Slow serves",
    "schema": [
        {
            "name": "multiplier",
            "type": "number",
            "title": "Speed multiplier",
            "default": 0.8,
            "min": 0.1,
            "max": 1,
            "precision": 2,
            "step": 0.01,
            "description": "Target speed relative to normal at the end of the round."
        },
        {
            "name": "variance",
            "type": "number",
            "title": "Multiplier variance (±)",
            "default": 0,
            "min": 0,
            "max": 0.9,
            "precision": 2,
            "step": 0.01,
            "description": "Random variation above or below the multiplier, sampled once per serve before applying the ramp. The range is limited to this speed category. Zero uses the multiplier directly."
        }
    ]
});

TennisBallPlay.attributes.add('fastServeSpeed', {
    "type": "json",
    "title": "Serve speed ramp · Fast serves",
    "schema": [
        {
            "name": "multiplier",
            "type": "number",
            "title": "Speed multiplier",
            "default": 1.5,
            "min": 1,
            "max": 3,
            "precision": 2,
            "step": 0.01,
            "description": "Target speed relative to normal at the end of the round."
        },
        {
            "name": "variance",
            "type": "number",
            "title": "Multiplier variance (±)",
            "default": 0,
            "min": 0,
            "max": 2,
            "precision": 2,
            "step": 0.01,
            "description": "Random variation above or below the multiplier, sampled once per serve before applying the ramp. The range is limited to this speed category. Zero uses the multiplier directly."
        }
    ]
});

TennisBallPlay.attributes.add('serveOverlap', {
    type: 'json',
    title: 'Overlapping serves',
    description: 'Allows one follow-up ball to launch while the current serve is still in flight. Hit windows stay in order.',
    schema: [
        { name: 'start', type: 'number', default: 0.6666666666666666, min: 0, max: 1, title: 'Overlap starts (round fraction)', description: 'Fraction of the timed round elapsed before a second incoming ball can launch. Two thirds means 20 seconds into a 30-second round. Set to 1 to disable overlap.' },
        { name: 'spacing', type: 'number', default: 0.5, min: 0.1, max: 1, title: 'Earliest follow-up launch (flight fraction)', description: 'Earliest point in the current ball flight to launch the follow-up. Launch may wait longer to leave enough time to hit both balls.' }
    ]
});

Object.assign(TennisBallPlay.prototype, {
    // Choose the next origin and hide the ball until the serve delay expires.
    queueServe(wait) {
        const game = this.game;
        this.pendingFollowUpSpeed = null;
        if (this.followUp) {
            // Transfer the in-flight ball to the reusable gameplay entity. Keep
            // its age and speed so the arc stays continuous and launch audio fires once.
            const follow = this.followUp;
            this.followUp = null;
            game.feed.copy(follow.origin);
            this.serveContact = follow.contact;
            this.serveSpeedClass = follow.speed.speedClass;
            this.serveTravelTime = follow.speed.travelTime;
            game.incomingTrailPoints = [];
            game.ballState = 'incoming';
            game.ballAge = follow.age;
            game.bonusTarget = follow.goldTargetIndex;
            game.paintTargets(game.bonusTarget);
            game.placeBall(follow.ball.getPosition().x, follow.ball.getPosition().y, follow.ball.getPosition().z);
            game.ball.enabled = true;
            game.ballShadow.enabled = true;
            follow.ball.destroy();
            follow.shadow.destroy();
            return;
        }
        const origins = (game.serveOrigins || []).filter(Boolean);
        const origin = origins[Math.floor(Math.random() * origins.length)];
        if (origin) game.feed.copy(origin.getPosition());
        this.serveContact = game.contact.clone();
        if (!game.practicing) {
            this.serveContact.x += (Math.random() * 2 - 1) * (game.serve.lateralVariation ?? 0.8);
        }
        game.incomingTrailPoints = [];
        game.ballState = 'waiting';
        game.ballAge = -wait;
        game.ball.enabled = false;
        game.ballShadow.enabled = false;
        game.bonusTarget = game.practicing ? 0 : (game.serveNumber + 1) % game.targets.length;
        game.paintTargets(game.bonusTarget);
    },

    // Choose one speed for the entire incoming flight using the timer at launch.
    chooseServeSpeed() {
        const game = this.game;
        const settings = this.serveSpeed;
        const elapsed = 1 - game.remaining / game.round.seconds;
        let speedClass = 'normal';
        let speedMultiplier = 1;
        if (!game.practicing && settings.rampStart < 1 && elapsed >= settings.rampStart) {
            const progress = pc.math.clamp((elapsed - settings.rampStart) / (1 - settings.rampStart), 0, 1);
            const fastShare = pc.math.clamp(settings.fastShare ?? 50, 0, 100);
            const slow = Math.random() * 100 >= fastShare;
            const category = slow ? this.slowServeSpeed : this.fastServeSpeed;
            const min = slow ? 0.1 : 1;
            const max = slow ? 1 : 3;
            const low = pc.math.clamp(category.multiplier - category.variance, min, max);
            const high = pc.math.clamp(category.multiplier + category.variance, min, max);
            const target = pc.math.lerp(low, high, Math.random());
            speedMultiplier = pc.math.lerp(1, target, 0.35 + 0.65 * progress);
            speedClass = speedMultiplier < 1 ? 'slow' : speedMultiplier > 1 ? 'fast' : 'normal';
        }
        return { speedClass, speedMultiplier, travelTime: settings.normalTravelTime / speedMultiplier };
    },

    emitServeStart(origin, speed, serveNumber, goldTargetIndex) {
        const game = this.game;
        const payload = {
            serveNumber, goldTargetIndex, practicing: game.practicing,
            origin: origin.clone(), ...speed
        };
        game.app.fire(this.eventNames.serveStart, payload);
        const speedEvent = speed.speedClass === 'slow' ? this.eventNames.slowServeStart :
            speed.speedClass === 'fast' ? this.eventNames.fastServeStart : null;
        if (speedEvent) game.app.fire(speedEvent, { ...payload, origin: origin.clone() });
    },

    incomingPosition(origin, contact, age, travelTime) {
        const t = age / travelTime;
        const y = t < 0.7 ? 1.48 * (1 - Math.pow(t / 0.7, 3)) + 0.13 :
            0.13 + 0.86 * Math.sin(Math.min(1, (t - 0.7) / 0.33) * Math.PI / 2);
        return new pc.Vec3(
            origin.x + (contact.x - origin.x) * t,
            y + (origin.y - 1.61) * Math.max(0, 1 - t / 0.7) + (contact.y - 0.98) * Math.min(1, t),
            origin.z + (contact.z - origin.z) * t
        );
    },

    // Launch the follow-up only when its contact window can survive the first return.
    tryLaunchFollowUp() {
        const game = this.game;
        const settings = this.serveOverlap;
        if (this.followUp || game.practicing || game.remaining <= 0 || !settings || settings.start >= 1) return;
        if (1 - game.remaining / game.round.seconds < settings.start ||
            game.ballAge < this.serveTravelTime * settings.spacing || game.ballAge >= this.serveTravelTime + game.serve.window) return;

        const speed = this.pendingFollowUpSpeed ??= this.chooseServeSpeed();
        // Estimate the latest time the active serve can finish. Only start the
        // follow-up if part of its hit window will still be available at handoff.
        const firstLatestEnd = this.serveTravelTime + game.serve.window +
            Math.max(0.48, game.shot.weakTime, game.shot.strongTime);
        const nextWindowEnd = game.ballAge + speed.travelTime + game.serve.window;
        if (nextWindowEnd < firstLatestEnd + Math.min(0.12, game.serve.window)) return;

        const stations = (game.serveOrigins || []).filter(Boolean);
        const origin = (stations[Math.floor(Math.random() * stations.length)]?.getPosition() ?? game.feed).clone();
        const contact = game.contact.clone();
        contact.x += (Math.random() * 2 - 1) * (game.serve.lateralVariation ?? 0.8);

        const ball = game.ball.clone();
        const shadow = game.ballShadow.clone();
        ball.name = 'Follow-up tennis ball';
        shadow.name = 'Follow-up tennis ball shadow';
        const outline = game.ball.children.indexOf(game.timingOutline);
        if (outline >= 0) ball.children[outline].enabled = false;
        game.ball.parent.addChild(ball);
        game.ballShadow.parent.addChild(shadow);
        ball.setPosition(origin);
        shadow.setPosition(origin.x, 0.014, origin.z);

        const goldTargetIndex = (game.serveNumber + 2) % game.targets.length;
        this.followUp = { ball, shadow, origin, contact, speed, age: 0, goldTargetIndex };
        this.emitServeStart(origin, speed, game.serveNumber + 2, goldTargetIndex);
    },

    updateFollowUp(dt) {
        const follow = this.followUp;
        if (!follow) return;
        follow.age += dt;
        const position = this.incomingPosition(follow.origin, follow.contact, follow.age, follow.speed.travelTime);
        follow.ball.setPosition(position);
        follow.shadow.setPosition(position.x, 0.014, position.z);
        this.emitServeBounce(follow.age, dt, follow.speed.travelTime, this.game.serveNumber + 2, position);
    },

    // A crossing check keeps the bounce cue from repeating across frames or at handoff.
    emitServeBounce(age, dt, travelTime, serveNumber, position) {
        const bounceTime = 0.7 * travelTime;
        if (age - dt < bounceTime && age >= bounceTime) {
            this.game.app.fire(this.eventNames.serveBounce, {
                serveNumber, practicing: this.game.practicing, position: position.clone()
            });
        }
    },

    // Check whether the incoming ball is within the hit window.
    inWindow() {
        const game = this.game;
        const opensAt = Math.max(0, this.serveTravelTime - game.serve.window);
        return game.ballState === 'incoming' && game.ballAge >= opensAt &&
            game.ballAge <= this.serveTravelTime + game.serve.window;
    },

    // Start the return arc and emit a confirmed contact event.
    hitFlick(power, shot) {
        const game = this.game;
        if (game.phase !== 'play') return;
        if (!game.inWindow()) return;

        game.shakeLeft = game.shakeDuration;
        game.zoomReleasePower = power;
        game.zoomReleaseAge = 0;
        game.hitPower = power;
        game.ballState = 'returning';
        game.ballAge = 0;
        game.returnStart = game.ball.getPosition().clone();
        game.returnTarget = shot.targetIndex;
        game.returnLanding = shot.position;
        game.returnOffset = new pc.Vec3();
        game.returnCurve = 0;
        game.returnDuration = pc.math.lerp(game.shot.weakTime, game.shot.strongTime, power);
        game.app.fire(this.eventNames.shotHit, {
            power, targetIndex: game.returnTarget, goldTargetIndex: game.bonusTarget,
            practicing: game.practicing, position: game.returnStart.clone()
        });
    },

    // Turn low-speed racket contact into a short return without a target lane.
    weakBounce() {
        const game = this.game;
        game.ballState = 'weakBounce';
        game.ballAge = 0;
        game.returnStart = game.ball.getPosition().clone();
        game.resetRally();
        game.flash('Swing harder');
        game.app.fire(this.eventNames.weakContact, {
            power: game.flickPower, practicing: game.practicing, position: game.returnStart.clone()
        });
    },

    // Move the ball and its court shadow together.
    placeBall(x, y, z) {
        const game = this.game;
        game.ball.setPosition(x, y, z);
        game.ballShadow.setPosition(x, 0.014, z);
    },

    // Project stored world positions each frame so the trail follows the camera.
    drawIncomingTrail(ctx, now) {
        const game = this.game;
        const settings = this.incomingTrail;
        const points = game.incomingTrailPoints;
        if (!settings?.width || !settings.opacity || game.ballState !== 'incoming' || !points?.length) return false;

        const lifetime = Math.max(30, settings.lifetime * 1000);
        while (points.length && now - points[0].time >= lifetime) points.shift();
        if (points.length < 2) return false;

        const rect = game.inputCanvas.getBoundingClientRect();
        const centre = game.ball.getPosition();
        const radius = game.ball.getWorldTransform().getScale().x * 0.5;
        const centreScreen = game.camera.worldToScreen(centre);
        const edgeScreen = game.camera.worldToScreen(
            centre.clone().add(game.viewCamera.right.clone().mulScalar(radius))
        );
        const screenRadius = Math.hypot(edgeScreen.x - centreScreen.x, edgeScreen.y - centreScreen.y);
        ctx.save();
        ctx.beginPath();
        ctx.rect(0, 0, game.trailCanvas.clientWidth, game.trailCanvas.clientHeight);
        ctx.moveTo(centreScreen.x + rect.left + screenRadius + 1, centreScreen.y + rect.top);
        ctx.arc(centreScreen.x + rect.left, centreScreen.y + rect.top, screenRadius + 1, 0, Math.PI * 2);
        // Cut the projected ball silhouette out of the overlay so the trail
        // appears behind the ball even though the canvas is above the 3D scene.
        ctx.clip('evenodd');
        const tint = this.serveSpeedClass === 'slow' ? settings.slowColour :
            this.serveSpeedClass === 'fast' ? settings.fastColour : settings.colour;
        ctx.strokeStyle = (tint ?? settings.colour).toString();
        ctx.lineCap = 'round';
        let previous = game.camera.worldToScreen(points[0].position);
        for (let i = 1; i < points.length; i++) {
            const sample = points[i];
            const current = game.camera.worldToScreen(sample.position);
            const strength = 1 - (now - sample.time) / lifetime;
            ctx.lineWidth = Math.max(0.1, settings.width * strength);
            ctx.globalAlpha = settings.opacity * strength;
            ctx.beginPath();
            ctx.moveTo(previous.x + rect.left, previous.y + rect.top);
            ctx.lineTo(current.x + rect.left, current.y + rect.top);
            ctx.stroke();
            previous = current;
        }
        ctx.restore();
        return true;
    },

    // Keep the outgoing miss visible while the reusable gameplay ball serves again.
    continueMissedServe() {
        const game = this.game;
        const ball = game.ball.clone();
        const shadow = game.ballShadow.clone();
        ball.name = 'Missed tennis ball';
        shadow.name = 'Missed tennis ball shadow';
        const outlineIndex = game.ball.children.indexOf(game.timingOutline);
        if (outlineIndex >= 0) ball.children[outlineIndex].enabled = false;
        game.ball.parent.addChild(ball);
        game.ballShadow.parent.addChild(shadow);
        ball.setPosition(game.ball.getPosition());
        shadow.setPosition(game.ballShadow.getPosition());

        // Continue past the contact point at the same horizontal velocity.
        // This visual copy does not take part in subsequent hit checks.
        const velocity = this.serveContact.clone().sub(game.feed).mulScalar(1 / this.serveTravelTime);
        velocity.y = 0;
        this.missedServes ??= [];
        this.missedServes.push({
            ball, shadow, velocity,
            position: ball.getPosition().clone(),
            goldTargetIndex: game.bonusTarget,
            practicing: game.practicing
        });
    },

    // Remove a missed ball only after its projected silhouette clears the viewport.
    updateMissedServes(dt) {
        const game = this.game;
        if (!this.missedServes?.length) return;
        const width = game.inputCanvas.clientWidth;
        const height = game.inputCanvas.clientHeight;
        const cameraPosition = game.viewCamera.getPosition();
        const cameraForward = game.viewCamera.forward;
        const cameraRight = game.viewCamera.right;
        for (let i = this.missedServes.length - 1; i >= 0; i--) {
            const miss = this.missedServes[i];
            const position = miss.position;
            position.x += miss.velocity.x * dt;
            position.z += miss.velocity.z * dt;
            const depth = position.clone().sub(cameraPosition).dot(cameraForward);
            if (depth >= game.camera.nearClip && depth <= game.camera.farClip) {
                const centre = game.camera.worldToScreen(position);
                const radius = miss.ball.getWorldTransform().getScale().x * 0.5;
                const edge = game.camera.worldToScreen(position.clone().add(cameraRight.clone().mulScalar(radius)));
                // Keep the ball until its radius also clears the screen edge.
                const margin = Math.hypot(edge.x - centre.x, edge.y - centre.y);
                if (centre.x + margin >= 0 && centre.x - margin <= width &&
                    centre.y + margin >= 0 && centre.y - margin <= height) {
                    miss.ball.setPosition(position);
                    miss.shadow.setPosition(position.x, 0.014, position.z);
                    continue;
                }
            }

            miss.ball.destroy();
            miss.shadow.destroy();
            this.missedServes.splice(i, 1);
            game.flash('Miss');
            game.app.fire(this.eventNames.missed, {
                goldTargetIndex: miss.goldTargetIndex, practicing: miss.practicing, position: position.clone()
            });
            game.app.fire(this.eventNames.shotResolved, {
                outcome: 'miss', targetIndex: null, goldTargetIndex: miss.goldTargetIndex,
                practicing: miss.practicing, points: 0, score: game.score, hits: game.hits
            });
        }
    },

    clearMissedServes() {
        if (this.followUp) {
            this.followUp.ball.destroy();
            this.followUp.shadow.destroy();
            this.followUp = null;
        }
        this.pendingFollowUpSpeed = null;
        for (const miss of this.missedServes ?? []) {
            miss.ball.destroy();
            miss.shadow.destroy();
        }
        this.missedServes = [];
    },

    // Advance the serve or return and resolve its outcome.
    updateBall(dt) {
        const game = this.game;
        this.updateMissedServes(dt);
        this.updateFollowUp(dt);
        // At zero, only balls that already launched can affect the result.
        if (!game.practicing && game.remaining <= 0 && game.ballState === 'waiting') {
            if (!this.missedServes?.length) game.finishRound();
            return;
        }
        if (game.ballState === 'roundCountdown') {
            game.ballAge += dt;
            if (game.ballAge < 0) {
                game.showCountdown(Math.ceil(-game.ballAge));
            } else {
                game.hideCountdown();
                game.flash('Go!');
                game.app.fire(this.eventNames.roundStart, { seconds: game.remaining });
                game.queueServe(0);
            }
            return;
        }
        const previousAge = game.ballAge;
        // Freeze only the incoming practice ball. Input and the racket still update.
        if (game.practicing && this.inWindow()) return;
        game.ballAge += dt;
        if (game.ballState === 'waiting' && game.ballAge >= 0) {
            game.ballState = 'incoming';
            game.ball.enabled = true;
            game.ballShadow.enabled = true;
            game.placeBall(game.feed.x, game.feed.y, game.feed.z);
            const speed = this.chooseServeSpeed();
            this.serveTravelTime = speed.travelTime;
            this.serveSpeedClass = speed.speedClass;
            if (game.practicing && game.serveNumber === 0) game.startPractice();
            this.emitServeStart(game.feed, speed, game.serveNumber + 1, game.bonusTarget);
        }
        if (game.ballState === 'incoming') {
            if (game.practicing) {
                const opensAt = Math.max(0, this.serveTravelTime - game.serve.window);
                game.ballAge = Math.min(game.ballAge, opensAt);
            }
            const position = this.incomingPosition(game.feed, this.serveContact, game.ballAge, this.serveTravelTime);
            game.placeBall(position.x, position.y, position.z);
            this.emitServeBounce(game.ballAge, game.ballAge - previousAge, this.serveTravelTime, game.serveNumber + 1, position);
            this.tryLaunchFollowUp();
            if (this.incomingTrail?.width) {
                const points = game.incomingTrailPoints;
                points.push({ position: game.ball.getPosition().clone(), time: performance.now() });
                if (points.length > 120) points.shift();
            }
            if (game.ballAge > this.serveTravelTime + game.serve.window + 0.09) {
                game.resetRally();
                this.continueMissedServe();
                game.serveNumber++;
                game.queueServe(game.serve.overlapDelay ?? 0.1);
            }
        } else if (game.ballState === 'weakBounce') {
            const t = pc.math.clamp(game.ballAge / 0.48, 0, 1);
            const start = game.returnStart;
            game.placeBall(start.x, pc.math.lerp(start.y, 0.115, t) + 0.28 * Math.sin(Math.PI * t), start.z - 0.9 * t);
            if (t >= 1) {
                game.app.fire(this.eventNames.shotResolved, {
                    outcome: 'weakHit', targetIndex: null, goldTargetIndex: game.bonusTarget,
                    practicing: game.practicing, points: 0, score: game.score, hits: game.hits
                });
                game.serveNumber++;
                game.queueServe(game.serve.missDelay);
            }
        } else if (game.ballState === 'returning') {
            const t = pc.math.clamp(game.ballAge / game.returnDuration, 0, 1);
            const target = game.returnLanding;
            const offset = game.returnOffset;
            const remaining = 1 - t;
            game.placeBall(
                pc.math.lerp(game.returnStart.x, target.x, t) + offset.x * remaining + game.returnCurve * 4 * t * remaining,
                pc.math.lerp(game.returnStart.y, target.y, t) + offset.y * remaining + game.shot.arc * Math.sin(Math.PI * t),
                pc.math.lerp(game.returnStart.z, target.z, t) + offset.z * remaining
            );
            game.ball.rotate((420 + 480 * game.hitPower) * dt, -game.returnCurve * 540 * dt, 0);
            if (t >= 1) {
                const correct = game.returnTarget === game.bonusTarget;
                // Use the multiplier earned before this shot. A correct return
                // then advances the streak for the next shot.
                const multiplier = correct && !game.practicing ? game.rallyMultiplier() : 1;
                const points = correct && !game.practicing ? game.round.hitPoints * multiplier : 0;
                if (correct && !game.practicing) {
                    game.score += points;
                    game.hits++;
                }
                if (!correct) {
                    game.resetRally();
                } else if (!game.practicing) {
                    game.rallyReturns++;
                    game.longestStreak = Math.max(game.longestStreak, game.rallyReturns);
                    game.updateRallyHud();
                }
                game.app.fire(this.eventNames.shotResolved, {
                    outcome: correct ? 'targetHit' : 'wrongTarget',
                    targetIndex: game.returnTarget, goldTargetIndex: game.bonusTarget,
                    practicing: game.practicing, points, score: game.score, hits: game.hits,
                    multiplier, rallyReturns: game.rallyReturns
                });
                if (!correct) {
                    game.flash('Wrong target');
                    game.app.fire(this.eventNames.wrongTarget, {
                        targetIndex: game.returnTarget, goldTargetIndex: game.bonusTarget,
                        practicing: game.practicing, position: game.ball.getPosition().clone()
                    });
                    game.serveNumber++;
                    game.queueServe(game.serve.missDelay);
                    return;
                }
                if (game.practicing) {
                    game.app.fire(this.eventNames.practiceTargetHit, {
                        targetIndex: game.returnTarget, position: game.ball.getPosition().clone(), points: 0
                    });
                    game.practicing = false;
                    game.hudUi.timeCaption.element.text = 'TIME';
                    game.hudUi.timeLabel.element.text = String(game.round.seconds);
                    game.hudUi.scoreGroup.enabled = true;
                    game.serveNumber = 0;
                    game.ballState = 'roundCountdown';
                    game.ballAge = -3;
                    game.ball.enabled = false;
                    game.ballShadow.enabled = false;
                    game.feedbackUi.hintText.element.text = 'Get ready!';
                    game.showCountdown(3);
                    return;
                }
                game.hudUi.scoreLabel.element.text = String(game.score);
                if (points > 0) {
                    game.app.fire(this.eventNames.pointsAwarded, {
                        points, score: game.score, hits: game.hits, multiplier, rallyReturns: game.rallyReturns,
                        targetIndex: game.returnTarget, position: game.ball.getPosition().clone()
                    });
                }
                game.flash('+' + points + (multiplier > 1 ? '  ×' + multiplier : ''));
                game.serveNumber++;
                game.queueServe(game.serve.interval);
            }
        }
    }
});
