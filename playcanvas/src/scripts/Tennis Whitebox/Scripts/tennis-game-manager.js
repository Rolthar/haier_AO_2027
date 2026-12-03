var TennisGameManager = pc.createScript('tennisGameManager');

TennisGameManager.attributes.add('eventNames', {
    "type": "json",
    "title": "Round events",
    "description": "Names sent to app.fire. Listeners should subscribe to the configured string on the PlayCanvas application.",
    "schema": [
        {
            "name": "title",
            "title": "Title shown",
            "type": "string",
            "default": "tennis:title",
            "description": "Fires after the attract screen is restored and its camera and UI are active. Fires on initial scene startup and when returning from results. Sends no arguments. Subscribe during initialize to receive the startup event."
        },
        {
            "name": "practiceStart",
            "title": "Practice started",
            "type": "string",
            "default": "tennis:practice:start",
            "description": "Fires once when the first practice serve launches, after the practice countdown clears. Sends no arguments. Use this cue for the practice start buzzer."
        },
        {
            "name": "roundEnd",
            "title": "Round ended",
            "type": "string",
            "default": "tennis:round:end",
            "description": "Fires after time reaches zero and all balls already in flight have resolved, once the results screen is prepared. The listener receives one object with the final score and hits. The score includes any returns completed after time reached zero."
        },
        {
            "name": "startCountdown",
            "title": "Start countdown tick",
            "type": "string",
            "default": "tennis:start:countdown",
            "description": "Fires once when each number appears before practice or the timed round, including the first number. Sends seconds and practicing. During the timed round the final-seconds tick uses its own event."
        },
        {
            "name": "countdown",
            "title": "Final seconds tick",
            "type": "string",
            "default": "tennis:round:countdown",
            "description": "Fires as the timed HUD enters 3, 2, and 1 seconds remaining. Receives seconds as a number in an object. Practice and the extra time for the final ball do not fire ticks."
        }
    ]
});

TennisGameManager.attributes.add('rally', {
    type: 'json',
    title: 'Rally multiplier',
    schema: [
        { name: 'returnsPerStep', type: 'number', default: 2, min: 1, precision: 0, title: 'Returns per multiplier step', description: 'Number of consecutive clean returns needed to add 1 to the next shot multiplier. Only returns to the gold target count. A wrong target, miss, or weak hit resets the rally.' },
        { name: 'maxMultiplier', type: 'number', default: 5, min: 1, precision: 0, title: 'Maximum multiplier', description: 'Highest scoring multiplier the player can reach during a rally.' }
    ]
});

TennisGameManager.attributes.add('round', {
    "type": "json",
    "title": "Round and scoring",
    "schema": [
        {
            "name": "practiceCountdownSeconds",
            "title": "Practice countdown (s)",
            "type": "number",
            "default": 5,
            "min": 0,
            "precision": 0,
            "description": "Whole seconds shown in the practice HUD before the first serve. Set to zero to use the regular serve delay."
        },
        {
            "name": "seconds",
            "title": "Round length (s)",
            "type": "number",
            "default": 30,
            "min": 1,
            "description": "Length of the timed round after a successful practice return."
        },
        {
            "name": "resultSeconds",
            "title": "Result display (s)",
            "type": "number",
            "default": 8,
            "min": 0.1,
            "description": "Time before the results screen returns to the title."
        },
        {
            "name": "hitPoints",
            "title": "Target points",
            "type": "number",
            "default": 100,
            "min": 0,
            "description": "Points awarded when a timed return reaches the gold target."
        },
        {
            "name": "feedbackSeconds",
            "title": "Shot feedback (s)",
            "type": "number",
            "default": 0.62,
            "min": 0.1,
            "description": "How long messages such as Miss and Wrong target stay visible."
        }
    ],
    "description": "Round duration, scoring, and feedback after the untimed practice serve."
});

TennisGameManager.attributes.add('systemLinks', {
    "type": "json",
    "title": "System links",
    "description": "Links to the four subsystem entities in this scene.",
    "schema": [
        {
            "name": "interfaceSystem",
            "type": "entity",
            "title": "Tennis Interface",
            "description": "Entity with the Tennis Interface script."
        },
        {
            "name": "ballPlaySystem",
            "type": "entity",
            "title": "Tennis Ball Play",
            "description": "Entity with the Tennis Ball Play script."
        },
        {
            "name": "racketInputSystem",
            "type": "entity",
            "title": "Tennis Racket Input",
            "description": "Entity with the Tennis Racket Input script."
        },
        {
            "name": "cameraEffectsSystem",
            "type": "entity",
            "title": "Tennis Camera Effects",
            "description": "Entity with the Tennis Camera Effects script."
        }
    ]
});

// Connect editor-owned settings and methods to the shared game state.
TennisGameManager.prototype.connectSystems = function () {
    // Editor groups own the values. The manager exposes live getters so the
    // gameplay methods can share settings without copying them.
    const settingPaths = {
        "interfaceSystem": "systemLinks.interfaceSystem",
        "ballPlaySystem": "systemLinks.ballPlaySystem",
        "racketInputSystem": "systemLinks.racketInputSystem",
        "cameraEffectsSystem": "systemLinks.cameraEffectsSystem",
        "targetSurfaces": "targets.targetSurfaces",
        "bonusSurface": "targets.bonusSurface",
        "serveOrigins": "serveMarkers.serveOrigins",
        "contactMarker": "serveMarkers.contactMarker",
        "ball": "ballVisuals.ball",
        "ballShadow": "ballVisuals.ballShadow",
        "timingOutline": "ballVisuals.timingOutline",
        "readyBall": "ballVisuals.readyBall",
        "racket": "equipment.racket",
        "racketHitbox": "equipment.racketHitbox",
        "viewCamera": "cameras.viewCamera",
        "attractCamera": "cameras.attractCamera",
        "attractBall": "cameras.attractBall",
        "shakeStrength": "impactShake.shakeStrength",
        "shakeDuration": "impactShake.shakeDuration"
    };
    const systems = [
        { script: this.systemLinks?.interfaceSystem?.script?.tennisInterface,
            settings: ["dragTrail","titleUi","resultsUi","hudUi","feedbackUi","targetSurfaces","bonusSurface"],
            methods: ["buildInterface","addTrailPoint","drawDragTrail","paintTargets","flash","presentResults"] },
        { script: this.systemLinks?.ballPlaySystem?.script?.tennisBallPlay,
            settings: ["serve","shot","ball","ballShadow","contactMarker","serveOrigins","timingOutline","readyBall"],
            methods: ["queueServe","inWindow","hitFlick","weakBounce","clearMissedServes","placeBall","updateBall","drawIncomingTrail"] },
        { script: this.systemLinks?.racketInputSystem?.script?.tennisRacketInput,
            settings: ["racket","racketHitbox","flick"],
            methods: ["beginFlick","projectReturn","aim","trackSwipeSample","projectRacketHitbox","sweptHitboxContains","cancelFlick","release","updateRacket"] },
        { script: this.systemLinks?.cameraEffectsSystem?.script?.tennisCameraEffects,
            settings: ["framing","viewCamera","attractCamera","attractBall","shakeStrength","shakeDuration"],
            methods: ["updateImpactShake","updateHitFov"] }
    ];
    if (systems.some(system => !system.script)) {
        console.error('Tennis Game Manager requires all four Tennis Systems scripts.');
        return false;
    }
    for (const { script, settings, methods } of systems) {
        script.game = this;
        for (const name of settings) {
            const [group, field] = (settingPaths[name] || name).split('.');
            Object.defineProperty(this, name, {
                configurable: true,
                get: () => field ? script[group]?.[field] : script[group]
            });
        }
        for (const name of methods) {
            this[name] = script[name].bind(script);
        }
    }
    return true;
};

// Resolve scene references and show the attract screen.
TennisGameManager.prototype.postInitialize = function () {
    if (!this.connectSystems()) {
        this.enabled = false;
        return;
    }
    this.phase = 'title';
    this.clock = 0;
    this.timingOutlineScale = this.timingOutline.getLocalScale().clone();
    this.practiceOutlineAge = 0;
    this.pointer = null;
    this.camera = this.viewCamera.camera;
    this.openingDemo = this.attractCamera.parent;
    this.zoomPower = 0;
    this.zoomReleaseAge = 0;
    this.zoomReleasePower = 0;
    this.cameraRest = this.viewCamera.getLocalPosition().clone();
    this.shakeLeft = 0;
    this.targets = this.targetSurfaces.map(tile => ({
        tile,
        material: tile.render.material,
        position: tile.getPosition()
    }));
    this.contact = this.contactMarker.getPosition().clone();
    this.feed = this.ball.getPosition().clone();
    this.ballDefault = this.ball.render.material;
    this.ballReady = this.readyBall.resource;
    this.bonusMaterial = this.bonusSurface.resource;
    this.flickPower = 0;
    this.once('destroy', this.clearMissedServes);
    this.buildInterface();
    this.showTitle();
};

// Reset the scene to its attract view.
TennisGameManager.prototype.showTitle = function () {
    this.clearMissedServes();
    this.practiceCountdownActive = false;
    this.hideCountdown();
    this.setPracticeHintSize(false);
    this.phase = 'title';
    this.camera.enabled = false;
    this.racket.enabled = false;
    this.openingDemo.enabled = true;
    this.pointer = null;
    this.titleUi.titleScreen.enabled = true;
    this.resultsUi.resultsScreen.enabled = false;
    this.hudUi.hud.enabled = false;
    this.feedbackUi.hint.enabled = false;
    this.feedbackUi.message.enabled = false;
    this.ball.enabled = false;
    this.ballShadow.enabled = false;
    this.paintTargets(1);
    this.app.fire(this.eventNames.title);
};

// Initialize a fresh session and queue untimed practice.
TennisGameManager.prototype.beginRound = function () {
    this.phase = 'play';
    this.practicing = true;
    this.openingDemo.enabled = false;
    this.racket.enabled = true;
    this.camera.enabled = true;
    this.remaining = this.round.seconds;
    this.score = 0;
    this.hits = 0;
    this.longestStreak = 0;
    this.rallyReturns = 0;
    this.updateRallyHud();
    this.serveNumber = 0;
    this.hudUi.scoreLabel.element.text = '0';
    this.hudUi.timeCaption.element.text = 'PRACTICE';
    const countdown = Math.max(0, Math.round(this.round.practiceCountdownSeconds ?? 5));
    this.practiceCountdownActive = countdown > 0;
    this.hudUi.timeLabel.element.text = countdown > 0 ? '' : 'Untimed';
    this.hudUi.scoreGroup.enabled = false;
    this.titleUi.titleScreen.enabled = false;
    this.resultsUi.resultsScreen.enabled = false;
    this.hudUi.hud.enabled = true;
    this.feedbackUi.hint.enabled = true;
    this.setPracticeHintSize(true);
    if (this.practiceCountdownActive) this.showPracticeCountdown(countdown);
    this.queueServe(this.practiceCountdownActive ? countdown : this.serve.interval);
};

TennisGameManager.prototype.setPracticeHintSize = function (active) {
    const text = this.feedbackUi.hintText.element;
    const background = this.feedbackUi.hintBackground.element;
    if (active && !this.practiceHintLayout) {
        this.practiceHintLayout = {
            fontSize: text.fontSize, lineHeight: text.lineHeight,
            textHeight: text.height, backgroundHeight: background.height,
            backgroundWidth: background.width
        };
        text.fontSize = 32;
        text.lineHeight = 36;
        text.height = 84;
        background.height = 112;
        background.width = this.practiceHintLayout.backgroundWidth + 24;
    } else if (!active && this.practiceHintLayout) {
        const layout = this.practiceHintLayout;
        text.fontSize = layout.fontSize;
        text.lineHeight = layout.lineHeight;
        text.height = layout.textHeight;
        background.height = layout.backgroundHeight;
        background.width = layout.backgroundWidth;
        this.practiceHintLayout = null;
    }
};

TennisGameManager.prototype.startPractice = function () {
    this.practiceCountdownActive = false;
    this.hideCountdown();
    this.hudUi.timeLabel.element.text = 'Untimed';
    this.app.fire(this.eventNames.practiceStart);
};

TennisGameManager.prototype.showPracticeCountdown = function (seconds) {
    this.showCountdown(seconds);
    this.feedbackUi.hintText.element.text = 'Slide your finger to aim.\nFlick the tennis ball at gold!';
};

TennisGameManager.prototype.showCountdown = function (seconds) {
    const text = this.feedbackUi.messageText;
    if (!this.countdownFeedbackScale) {
        this.countdownFeedbackScale = text.getLocalScale().clone();
        text.setLocalScale(this.countdownFeedbackScale.clone().mulScalar(2));
    }
    text.element.text = String(seconds);
    this.feedbackUi.message.enabled = true;
    if (seconds === this.lastStartCountdownDigit) return;
    this.lastStartCountdownDigit = seconds;
    this.app.fire(this.eventNames.startCountdown ?? 'tennis:start:countdown', {
        seconds, practicing: this.practicing
    });
};

TennisGameManager.prototype.hideCountdown = function () {
    this.lastStartCountdownDigit = null;
    if (!this.countdownFeedbackScale) return;
    this.feedbackUi.messageText.setLocalScale(this.countdownFeedbackScale);
    this.countdownFeedbackScale = null;
    this.feedbackUi.message.enabled = false;
};

// Show final points and start the results timeout.
TennisGameManager.prototype.rallyMultiplier = function () {
    const step = Math.max(1, Math.round(this.rally.returnsPerStep));
    return Math.min(Math.max(1, Math.round(this.rally.maxMultiplier)), 1 + Math.floor(this.rallyReturns / step));
};

TennisGameManager.prototype.updateRallyHud = function () {
    const caption = this.hudUi.scoreGroup.findByName('Tennis score caption');
    if (caption?.element) caption.element.text = 'SCORE ×' + this.rallyMultiplier();
};

TennisGameManager.prototype.resetRally = function () {
    if (this.practicing || !this.rallyReturns) return;
    this.rallyReturns = 0;
    this.updateRallyHud();
};

TennisGameManager.prototype.finishRound = function () {
    this.clearMissedServes();
    this.phase = 'result';
    this.cancelFlick(this.pointer);
    this.resultAge = 0;
    this.hudUi.hud.enabled = false;
    this.resultsUi.resultsScreen.enabled = true;
    this.feedbackUi.hint.enabled = false;
    this.feedbackUi.message.enabled = false;
    this.ball.enabled = false;
    this.ballShadow.enabled = false;
    this.presentResults();
    this.app.fire(this.eventNames.roundEnd, { score: this.score, hits: this.hits });
};

// Advance presentation, timers, and ball play for the current phase.
TennisGameManager.prototype.updatePracticeOutline = function (dt) {
    const scale = this.timingOutlineScale;
    if (this.phase === 'play' && this.practicing && this.inWindow()) {
        const pulse = 2 - Math.cos(this.practiceOutlineAge * 2 * Math.PI);
        this.timingOutline.setLocalScale(scale.x * pulse, scale.y * pulse, scale.z * pulse);
        this.practiceOutlineAge += dt;
    } else if (this.practiceOutlineAge !== 0) {
        this.timingOutline.setLocalScale(scale);
        this.practiceOutlineAge = 0;
    }
};

TennisGameManager.prototype.update = function (dt) {
    this.clock += dt;
    if (this.phase === 'title') this.titleUi.startButton.element.opacity = 0.88 + 0.12 * Math.cos(this.clock * Math.PI);
    this.drawDragTrail();
    const aspect = this.inputCanvas.clientWidth / Math.max(1, this.inputCanvas.clientHeight);
    this.updateHitFov(dt, aspect);
    this.updateImpactShake(dt);
    this.updateRacket(dt);
    this.timingOutline.enabled = this.phase === 'play' && this.inWindow();

    if (this.phase === 'result') {
        this.resultAge += dt;
        if (this.resultAge >= this.round.resultSeconds) this.showTitle();
    }
    if (this.phase !== 'play') return;

    if (!this.practicing && this.ballState !== 'roundCountdown') {
        const previousSeconds = Math.ceil(this.remaining);
        this.remaining = Math.max(0, this.remaining - dt);
        const seconds = Math.ceil(this.remaining);
        this.hudUi.timeLabel.element.text = String(seconds);
        if (seconds >= 1 && seconds <= 3 && seconds < previousSeconds) {
            this.app.fire(this.eventNames.countdown, { seconds });
        }
    }
    this.updateBall(dt);
    this.updatePracticeOutline(dt);
    if (this.phase !== 'play' || this.ballState === 'roundCountdown') return;
    if (this.practiceCountdownActive) {
        this.showPracticeCountdown(Math.max(1, Math.ceil(-this.ballAge)));
        return;
    }
    if (!this.practicing && this.practiceHintLayout) this.setPracticeHintSize(false);
    if (this.clock >= this.feedbackUntil) this.feedbackUi.message.enabled = false;
    const ready = this.inWindow();
    this.timingOutline.enabled = ready;
    this.feedbackUi.hintBackground.element.color = ready ? this.hintReadyColor : this.hintIdleColor;
    this.feedbackUi.hintText.element.color = ready ? this.hintReadyText : this.hintIdleText;
    this.feedbackUi.hintText.element.text = 'Swipe through the tennis ball toward gold';
    if (ready) {
        this.feedbackUi.hintText.element.text = this.practicing ?
            'Now! Flick through the ball\ntoward the gold target!' : 'Swipe through the ball toward gold';
    } else if (this.practicing) {
        this.feedbackUi.hintText.element.text = 'Watch for the ball to glow.\nThat’s your cue to flick!';
    }
};
