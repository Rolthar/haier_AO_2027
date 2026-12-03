var TennisInterface = pc.createScript('tennisInterface');

TennisInterface.attributes.add('dragTrail', {
    "type": "json",
    "title": "Drag trail",
    "schema": [
        {
            "name": "width",
            "title": "Width (CSS pixels)",
            "type": "number",
            "default": 7,
            "min": 0,
            "max": 40,
            "description": "Trail width in CSS pixels. Set to zero to hide it."
        },
        {
            "name": "lifetime",
            "title": "Fade time (s)",
            "type": "number",
            "default": 0.32,
            "min": 0.03,
            "max": 2,
            "description": "How long each trail sample stays visible."
        },
        {
            "name": "colour",
            "title": "Colour",
            "type": "rgb",
            "default": [
                0.65,
                1,
                0.84
            ],
            "description": "Tint of the swipe trail."
        }
    ],
    "description": "Appearance of the fading pointer path during play."
});

TennisInterface.attributes.add('titleUi', {
    "type": "json",
    "title": "Title screen",
    "description": "Links to editable native elements under Tennis UI.",
    "schema": [
        {
            "name": "titleScreen",
            "type": "entity",
            "description": "Group visible on the title screen.",
            "title": "Title Screen"
        },
        {
            "name": "startButton",
            "type": "entity",
            "description": "Input element that starts practice.",
            "title": "Start Button"
        }
    ]
});

TennisInterface.attributes.add('resultsUi', {
    "type": "json",
    "title": "Results screen",
    "description": "Links to editable native elements under Tennis UI.",
    "schema": [
        {
            "name": "resultsScreen",
            "type": "entity",
            "description": "Group visible at the end of the timed round.",
            "title": "Results Screen"
        },
        {
            "name": "resultsButton",
            "type": "entity",
            "description": "Input element that returns to the title.",
            "title": "Results Button"
        },
        {
            "name": "resultsScore",
            "type": "entity",
            "description": "Text element for final points.",
            "title": "Results Score"
        },
        {
            "name": "resultsHits",
            "type": "entity",
            "description": "Text element for the final target hit count.",
            "title": "Results Hits"
        }
    ]
});

TennisInterface.attributes.add('hudUi', {
    "type": "json",
    "title": "Score and timer",
    "description": "Links to editable native elements under Tennis UI.",
    "schema": [
        {
            "name": "hud",
            "type": "entity",
            "description": "Group containing the gameplay score and timer.",
            "title": "HUD"
        },
        {
            "name": "scoreGroup",
            "type": "entity",
            "description": "Score block that becomes visible when practice ends.",
            "title": "Score Group"
        },
        {
            "name": "scoreLabel",
            "type": "entity",
            "description": "Text element for current points.",
            "title": "Score Label"
        },
        {
            "name": "timeLabel",
            "type": "entity",
            "description": "Text element for the countdown or Untimed.",
            "title": "Time Label"
        },
        {
            "name": "timeCaption",
            "type": "entity",
            "description": "Text element that switches between PRACTICE and TIME.",
            "title": "Time Caption"
        }
    ]
});

TennisInterface.attributes.add('feedbackUi', {
    "type": "json",
    "title": "Prompts and feedback",
    "description": "Links to editable native elements under Tennis UI.",
    "schema": [
        {
            "name": "hint",
            "type": "entity",
            "description": "Group for the current instruction.",
            "title": "Hint"
        },
        {
            "name": "hintText",
            "type": "entity",
            "description": "Text element for timing and aiming instructions.",
            "title": "Hint Text"
        },
        {
            "name": "hintBackground",
            "type": "entity",
            "description": "Image element tinted when the hit window opens.",
            "title": "Hint Background"
        },
        {
            "name": "message",
            "type": "entity",
            "description": "Group for brief feedback after each shot.",
            "title": "Message"
        },
        {
            "name": "messageText",
            "type": "entity",
            "description": "Text element for outcomes and points earned.",
            "title": "Message Text"
        }
    ]
});

TennisInterface.attributes.add('targets', {
    "type": "json",
    "title": "Target display",
    "description": "Target references and the active target material.",
    "schema": [
        {
            "name": "targetSurfaces",
            "type": "entity",
            "array": true,
            "description": "Assign the lane entities in left, centre, right order. Their positions are return destinations."
        },
        {
            "name": "bonusSurface",
            "type": "asset",
            "assetType": "material",
            "description": "Material applied to the active gold target."
        }
    ]
});

TennisInterface.attributes.add('uiClickEvent', {
    type: 'string', default: 'tennis:ui:click', title: 'UI click event',
    description: 'Fires once when the tennis UI accepts Start or Back to start, before the screen changes. Receives action and entity. Tap anywhere on the title counts as Start. Leave blank to disable the cue.'
});

Object.assign(TennisInterface.prototype, {
    // Bind native UI controls and pointer listeners, then create the trail canvas.
    presentResults() {
        const game = this.game;
        const results = game.resultsUi.resultsScreen;
        const write = (name, text) => {
            const element = results.findByName(name)?.element;
            if (element) element.text = text;
        };
        game.resultsUi.resultsScore.element.text = String(game.score);
        game.resultsUi.resultsHits.element.text = 'SCORE';
        write('Results duration', 'You rallied for ' + (game.round.seconds - game.remaining).toFixed(1) + ' s');
        write('Results shots', game.hits + (game.hits === 1 ? ' shot landed' : ' shots landed'));
        write('Results streak', 'LONGEST STREAK   ' + game.longestStreak);
    },

    buildInterface() {
        const game = this.game;
        game.inputCanvas = game.app.graphicsDevice.canvas;
        const trail = document.createElement('canvas');
        trail.setAttribute('aria-hidden', 'true');
        Object.assign(trail.style, {
            position: 'fixed', inset: '0', width: '100%', height: '100%',
            pointerEvents: 'none', zIndex: '20'
        });
        document.body.appendChild(trail);
        game.trailCanvas = trail;
        game.trailContext = trail.getContext('2d');
        game.hintIdleColor = game.feedbackUi.hintBackground.element.color.clone();
        game.hintIdleText = game.feedbackUi.hintText.element.color.clone();
        game.hintReadyColor = new pc.Color(0.75, 0.98, 0.46);
        game.hintReadyText = new pc.Color(0.05, 0.11, 0.19);
        game.trailPoints = [];
        game.trailDirty = false;

        const canvas = game.inputCanvas;
        const previousTouchAction = canvas.style.touchAction;
        canvas.style.touchAction = 'none';
        const listeners = new AbortController();
        const options = { signal: listeners.signal };
        const fireUiClick = (action, entity) => {
            if (this.uiClickEvent) game.app.fire(this.uiClickEvent, { action, entity });
        };
        const startPractice = () => {
            if (game.phase !== 'title') return;
            fireUiClick('start', game.titleUi.startButton);
            game.beginRound();
        };
        const start = game.titleUi.startButton.element.on('click', startPractice);
        const back = game.resultsUi.resultsButton.element.on('click', () => {
            if (game.phase !== 'result') return;
            fireUiClick('backToStart', game.resultsUi.resultsButton);
            game.showTitle();
        });
        canvas.addEventListener('pointerdown', event => game.beginFlick(event), options);
        window.addEventListener('pointermove', event => game.aim(event), options);
        window.addEventListener('pointerup', event => {
            if (game.phase === 'title' && event.target === canvas && event.button === 0) {
                startPractice();
            } else {
                game.release(event);
            }
        }, options);
        window.addEventListener('pointercancel', event => game.cancelFlick(event.pointerId), options);
        canvas.addEventListener('lostpointercapture', event => game.cancelFlick(event.pointerId), options);
        game.once('destroy', () => {
            start.off();
            back.off();
            listeners.abort();
            canvas.style.touchAction = previousTouchAction;
            trail.remove();
        });
    },

    // Record a distinct screen-space sample for the swipe trail.
    addTrailPoint(event) {
        const game = this.game;
        const points = game.trailPoints;
        const last = points[points.length - 1];
        if (last && last.x === event.clientX && last.y === event.clientY) return;
        points.push({ x: event.clientX, y: event.clientY, time: performance.now() });
    },

    // Draw the fading trail and discard expired samples.
    drawDragTrail() {
        const game = this.game;
        const points = game.trailPoints;
        const ctx = game.trailContext;
        const hasIncoming = game.phase === 'play' && game.ballState === 'incoming' && game.incomingTrailPoints?.length;
        if (!ctx || (!points.length && !hasIncoming && !game.trailDirty)) return;

        const now = performance.now();
        const lifetime = Math.max(30, game.dragTrail.lifetime * 1000);
        while (points.length && now - points[0].time >= lifetime) points.shift();
        const canvas = game.trailCanvas;
        const ratio = Math.min(window.devicePixelRatio || 1, 2);
        const width = Math.round(canvas.clientWidth * ratio);
        const height = Math.round(canvas.clientHeight * ratio);
        if (canvas.width !== width || canvas.height !== height) {
            canvas.width = width;
            canvas.height = height;
        }
        ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
        ctx.clearRect(0, 0, canvas.clientWidth, canvas.clientHeight);
        const incomingDrawn = game.phase === 'play' && game.drawIncomingTrail(ctx, now);
        const pointerTrail = points.length > 0 && game.phase === 'play';
        game.trailDirty = incomingDrawn || pointerTrail;
        if (!pointerTrail) return;

        ctx.strokeStyle = game.dragTrail.colour.toString();
        ctx.lineCap = 'round';
        for (let i = 1; i < points.length; i++) {
            const point = points[i];
            const strength = 1 - (now - point.time) / lifetime;
            ctx.lineWidth = Math.max(0.1, game.dragTrail.width * strength);
            ctx.globalAlpha = strength;
            ctx.beginPath();
            ctx.moveTo(points[i - 1].x, points[i - 1].y);
            ctx.lineTo(point.x, point.y);
            ctx.stroke();
        }
        ctx.globalAlpha = 1;
    },

    // Apply the gold material to the active lane.
    paintTargets(bonus) {
        const game = this.game;
        game.targets.forEach((target, index) => {
            target.tile.render.material = index === bonus ? game.bonusMaterial : target.material;
        });
    },

    // Show temporary shot feedback.
    flash(text) {
        const game = this.game;
        game.feedbackUi.messageText.element.text = text;
        game.feedbackUi.message.enabled = true;
        game.feedbackUntil = game.clock + game.round.feedbackSeconds;
    }
});
