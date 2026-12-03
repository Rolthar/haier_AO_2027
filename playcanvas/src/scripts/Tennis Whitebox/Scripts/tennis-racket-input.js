var TennisRacketInput = pc.createScript('tennisRacketInput');

TennisRacketInput.attributes.add('flick', {
    "type": "json",
    "title": "Forward flick",
    "schema": [
        {
            "name": "speed",
            "title": "Minimum racket speed (screen heights/sec)",
            "type": "number",
            "default": 0.32,
            "min": 0.02,
            "description": "Minimum swipe speed in screen heights per second while the hit window is open."
        },
        {
            "name": "radius",
            "title": "Hitbox padding (screen heights)",
            "type": "number",
            "default": 0.015,
            "min": 0,
            "description": "Extra padding around the projected racket box, as a fraction of screen height."
        }
    ],
    "description": "Swipe speed and screen-space hitbox tolerance."
});

TennisRacketInput.attributes.add('equipment', {
    "type": "json",
    "title": "Racket and hitbox",
    "description": "Scene references for input tracking and screen-space contact.",
    "schema": [
        {
            "name": "racket",
            "type": "entity",
            "description": "Tracking pivot for the racket model. Its parent sets the rest pose."
        },
        {
            "name": "racketHitbox",
            "type": "entity",
            "title": "Racket face hitbox",
            "description": "Child box collider projected into screen space. Edit its position and Collision Half Extents to align it with the racket face."
        }
    ]
});

TennisRacketInput.attributes.add('followThrough', {
    type: 'json',
    title: 'Hit follow-through',
    schema: [
        { name: 'duration', type: 'number', default: 0.3, min: 0.08, max: 0.8, title: 'Duration (s)', description: 'Time for the racket to swing from its pivot and ease back after contact.' },
        { name: 'angle', type: 'number', default: 42, min: 0, max: 85, title: 'Full-power angle (°)', description: 'Maximum pivot rotation from the swipe direction at full power. Set to zero to disable the animation.' }
    ]
});

TennisRacketInput.attributes.add('whoosh', {
    type: 'json',
    title: 'Swing whoosh',
    description: 'Plays the Whoosh sound slot on fast forward or sideways swipes. Swipes back toward the camera are silent.',
    schema: [
        { name: 'triggerSpeed', type: 'number', default: 1, min: 0.05, step: 0.05, title: 'Trigger speed', description: 'Minimum speed in screen heights per second. A fast swipe can play even when the racket misses the ball.' },
        { name: 'highPitchSpeed', type: 'number', default: 2, min: 0.05, step: 0.05, title: 'Top pitch speed', description: 'Speed in screen heights per second at which pitch reaches its maximum multiplier.' },
        { name: 'lowPitch', type: 'number', default: 0.85, min: 0.1, step: 0.05, title: 'Low pitch multiplier', description: 'Multiplies the Sound slot pitch at trigger speed.' },
        { name: 'highPitch', type: 'number', default: 1.3, min: 0.1, step: 0.05, title: 'High pitch multiplier', description: 'Multiplies the Sound slot pitch at top pitch speed.' },
        { name: 'cooldown', type: 'number', default: 0.18, min: 0, step: 0.01, title: 'Cooldown (s)', description: 'Minimum time between whooshes to keep quick repeated swipes from chattering.' }
    ]
});

const tennisWhooshForward = new pc.Vec2(0, -1);

Object.assign(TennisRacketInput.prototype, {
    // Capture one pointer and snap the racket to its initial position.
    beginFlick(event) {
        const game = this.game;
        if (game.phase !== 'play' || game.pointer !== null || event.button !== 0) return;
        game.trailPoints.length = 0;
        this.lastFastWhooshSample = null;
        this.aimFrames = [];
        this.returnSteering = null;
        game.pointer = event.pointerId;
        game.aimIndex = 1;
        game.pointerSample = { x: event.clientX, y: event.clientY, time: event.timeStamp };
        game.flickPower = 0;
        game.aim(event);
        game.updateRacket(0, true);
        if (event.isTrusted) game.inputCanvas.setPointerCapture(event.pointerId);
    },

    // Intersect the impact ray with the actual target bounds projected to screen.
    projectReturn(direction, ballScreen) {
        const game = this.game;
        const padding = game.inputCanvas.clientHeight * (game.shot.targetPadding ?? 0.008);
        let hit = null;

        if (direction.y < -0.01) {
            for (const [index, target] of game.targets.entries()) {
                for (const mesh of target.tile.render?.meshInstances ?? []) {
                    const box = mesh.aabb;
                    const min = box.getMin();
                    const max = box.getMax();
                    let left = Infinity, right = -Infinity, top = Infinity, bottom = -Infinity;
                    for (let corner = 0; corner < 8; corner++) {
                        const screen = game.camera.worldToScreen(new pc.Vec3(
                            corner & 1 ? max.x : min.x,
                            corner & 2 ? max.y : min.y,
                            corner & 4 ? max.z : min.z
                        ));
                        left = Math.min(left, screen.x);
                        right = Math.max(right, screen.x);
                        top = Math.min(top, screen.y);
                        bottom = Math.max(bottom, screen.y);
                    }

                    const intersect = (margin) => {
                        let enter = 0, exit = Infinity;
                        for (const [origin, velocity, lower, upper] of [
                            [ballScreen.x, direction.x, left - margin, right + margin],
                            [ballScreen.y, direction.y, top - margin, bottom + margin]
                        ]) {
                            if (Math.abs(velocity) < 0.0001) {
                                if (origin < lower || origin > upper) return Infinity;
                                continue;
                            }
                            const first = (lower - origin) / velocity;
                            const last = (upper - origin) / velocity;
                            enter = Math.max(enter, Math.min(first, last));
                            exit = Math.min(exit, Math.max(first, last));
                        }
                        return enter <= exit ? enter : Infinity;
                    };
                    const direct = intersect(padding);
                    if (Number.isFinite(direct)) {
                        if (!hit || direct < hit.enter) hit = { index, enter: direct };
                    }
                }
            }
        }

        if (hit) {
            return { targetIndex: hit.index, position: game.targets[hit.index].position.clone() };
        }

        // A shot through a gap selects the target nearest the forward swipe ray.
        const lengthSquared = direction.x ** 2 + direction.y ** 2;
        let closest = 0;
        let bestDistance = Infinity;
        for (const [index, target] of game.targets.entries()) {
            const centre = game.camera.worldToScreen(target.position);
            const dx = centre.x - ballScreen.x;
            const dy = centre.y - ballScreen.y;
            const along = Math.max(0, (dx * direction.x + dy * direction.y) / Math.max(0.0001, lengthSquared));
            const distance = (dx - direction.x * along) ** 2 + (dy - direction.y * along) ** 2;
            if (distance < bestDistance) {
                closest = index;
                bestDistance = distance;
            }
        }
        return { targetIndex: closest, position: game.targets[closest].position.clone() };
    },

    // Process coalesced pointer samples before the latest input sample.
    aim(event) {
        const game = this.game;
        if (event.pointerId !== game.pointer) return;
        const samples = event.getCoalescedEvents?.() || [];
        for (const sample of samples) game.trackSwipeSample(sample);
        game.trackSwipeSample(event);
    },

    // Measure swipe speed and check the moving racket box against the ball.
    trackSwipeSample(event) {
        const game = this.game;
        if (game.dragTrail.width > 0) game.addTrailPoint(event);
        const previous = game.pointerSample;
        const x = event.clientX, y = event.clientY;
        game.pointerSample = { x, y, time: Math.max(previous.time, event.timeStamp) };
        if (x === previous.x && y === previous.y) return;
        const dx = x - previous.x, dy = y - previous.y;
        const distance = Math.hypot(dx, dy);
        this.recordAimMovement(dx, dy);
        const height = Math.max(1, game.inputCanvas.clientHeight);
        // A pointer held still produces no movement samples. Measure the swing, not the wait.
        const sampleSeconds = pc.math.clamp((event.timeStamp - previous.time) / 1000, 0.008, 0.05);
        const speed = distance / height / sampleSeconds;
        game.flickPower = pc.math.clamp(speed / 1.8, 0, 1);
        this.playSwingWhoosh(speed, game.pointerSample.time, dx / distance, dy / distance);
        if (!game.inWindow()) return;

        if (!game.racketHitbox?.collision) return;
        // Capture both racket poses in camera pixels. Updating the pose immediately
        // here lets us test fast swipes between input samples, even between frames.
        const before = game.projectRacketHitbox();
        game.updateRacket(0);
        const after = game.projectRacketHitbox();
        const ball = game.camera.worldToScreen(game.ball.getPosition());
        if (!game.sweptHitboxContains(ball, before, after, height * game.flick.radius)) return;

        if (speed < game.flick.speed) {
            game.weakBounce();
        } else {
            const direction = this.averageAimDirection(dx / distance, dy / distance);
            const shot = game.projectReturn(direction, ball);
            this.startFollowThrough(direction.x, direction.y, game.flickPower);
            this.returnSteering = {
                frame: this.aimFrame ?? 0, pointer: game.pointer, origin: { x: ball.x, y: ball.y },
                direction, x: 0, y: 0, count: 0
            };
            game.hitFlick(game.flickPower, shot);
        }
    },

    playSwingWhoosh(speed, timestamp, directionX, directionY) {
        const settings = this.whoosh ?? {};
        const threshold = settings.triggerSpeed ?? 1;
        if (speed < threshold * 0.7) this.lastFastWhooshSample = null;
        if (speed < threshold) return;

        // Screen-up reaches into court, matching the racket's touch depth mapping.
        const direction = (this.whooshDirection ??= new pc.Vec2()).set(directionX, directionY);
        if (direction.dot(tennisWhooshForward) < 0) {
            this.lastFastWhooshSample = null;
            return;
        }

        // Group consecutive fast pointer samples into one swing.
        const previousFastSample = this.lastFastWhooshSample;
        this.lastFastWhooshSample = timestamp;
        if (previousFastSample != null && timestamp - previousFastSample < 120) return;
        if (timestamp - (this.lastWhooshTime ?? -Infinity) < (settings.cooldown ?? 0.18) * 1000) return;

        const sound = this.game.racket.sound;
        const slot = sound?.slot('Whoosh');
        if (!sound?.enabled || slot?.asset == null) return;
        const range = Math.max(0.01, (settings.highPitchSpeed ?? 2) - threshold);
        const amount = pc.math.clamp((speed - threshold) / range, 0, 1);
        const multiplier = pc.math.lerp(settings.lowPitch ?? 0.85, settings.highPitch ?? 1.3, amount);
        const instance = sound.play('Whoosh');
        if (!instance) return;
        instance.pitch *= multiplier;
        this.lastWhooshTime = timestamp;
    },

    recordAimMovement(dx, dy) {
        const frame = this.aimFrame ?? 0;
        const frames = this.aimFrames ??= [];
        while (frames.length && frames[0].frame <= frame - 5) frames.shift();

        // Give each game frame one vote, even if the device reports several moves.
        const latest = frames[frames.length - 1];
        if (latest?.frame === frame) {
            latest.dx += dx;
            latest.dy += dy;
        } else {
            frames.push({ frame, dx, dy });
        }
    },

    steerReturn() {
        const game = this.game;
        const steer = this.returnSteering;
        if (!steer || game.phase !== 'play' || game.ballState !== 'returning') return;
        const frame = this.aimFrame ?? 0;
        if (frame - steer.frame > 15 || game.pointer !== null && game.pointer !== steer.pointer) {
            this.returnSteering = null;
            return;
        }

        // Read a completed frame so coalesced pointer events contribute one direction.
        const movement = this.aimFrames[this.aimFrames.length - 1];
        if (movement?.frame !== frame || frame === steer.frame) return;
        const length = Math.hypot(movement.dx, movement.dy);
        if (!length) return;
        const x = movement.dx / length;
        const y = movement.dy / length;
        const launch = steer.direction;
        if (x * launch.x + y * launch.y < Math.SQRT1_2) return;

        steer.x += x;
        steer.y += y;
        steer.count++;
        const direction = {
            x: 0.6 * launch.x + 0.4 * steer.x / steer.count,
            y: 0.6 * launch.y + 0.4 * steer.y / steer.count
        };
        const shot = this.projectReturn(direction, steer.origin);
        const curve = (launch.x - direction.x) * 2;
        const t = game.ballAge / game.returnDuration;
        if (t >= 1) return;

        // Preserve the current ball position when a new target changes the path.
        // This correction fades out before landing so the ball reaches the lane center.
        const offset = game.returnOffset;
        const previous = game.returnLanding;
        const remaining = 1 - t;
        offset.x += (previous.x - shot.position.x) * t / remaining + (game.returnCurve - curve) * 4 * t;
        offset.y += (previous.y - shot.position.y) * t / remaining;
        offset.z += (previous.z - shot.position.z) * t / remaining;
        game.returnTarget = shot.targetIndex;
        game.returnLanding = shot.position;
        game.returnCurve = curve;
    },

    averageAimDirection(contactX, contactY) {
        const contactFrame = this.aimFrame ?? 0;
        let historyX = 0;
        let historyY = 0;
        let count = 0;
        for (const { frame, dx, dy } of this.aimFrames) {
            if (frame === contactFrame) continue;
            const length = Math.hypot(dx, dy);
            if (length === 0) continue;
            const x = dx / length;
            const y = dy / length;
            // Keep earlier motion within 45 degrees of the swipe at contact.
            if (x * contactX + y * contactY < Math.SQRT1_2) continue;
            historyX += x;
            historyY += y;
            count++;
        }

        if (count === 0) return { x: contactX, y: contactY };

        // The sample that made contact gets more weight than all earlier frames combined.
        const x = 0.6 * contactX + 0.4 * historyX / count;
        const y = 0.6 * contactY + 0.4 * historyY / count;
        const length = Math.hypot(x, y);
        return { x: x / length, y: y / length };
    },

    // Project the eight collider corners to get its screen bounds.
    projectRacketHitbox() {
        const game = this.game;
        const box = game.racketHitbox;
        const extents = box.collision.halfExtents;
        // The collider is defined in racket-local space. Project its eight
        // transformed corners, then enclose them in a screen-aligned rectangle.
        const transform = box.getWorldTransform();
        const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
        const corner = new pc.Vec3();
        for (let i = 0; i < 8; i++) {
            corner.set(i & 1 ? extents.x : -extents.x,
                i & 2 ? extents.y : -extents.y, i & 4 ? extents.z : -extents.z);
            const point = game.camera.worldToScreen(transform.transformPoint(corner));
            bounds.minX = Math.min(bounds.minX, point.x);
            bounds.minY = Math.min(bounds.minY, point.y);
            bounds.maxX = Math.max(bounds.maxX, point.x);
            bounds.maxY = Math.max(bounds.maxY, point.y);
        }
        return bounds;
    },

    // Check whether the moving screen bounds cover the ball during a sample.
    sweptHitboxContains(point, before, after, padding) {
        const game = this.game;
        // Treat the four edges as moving linearly from the old rectangle to the
        // new one. Intersect their valid time intervals on [0, 1]. This detects
        // fast swipes without accepting every point in the union of the boxes.
        let enter = 0;
        let exit = 1;
        for (const [key, coordinate, sign] of [
            ['minX', point.x, 1], ['maxX', point.x, -1],
            ['minY', point.y, 1], ['maxY', point.y, -1]
        ]) {
            // This edge contains the ball where its signed distance is <= 0.
            const start = sign * (before[key] - coordinate) - padding;
            const end = sign * (after[key] - coordinate) - padding;
            if (start > 0 && end > 0) return false;
            if (start > 0) enter = Math.max(enter, start / (start - end));
            if (end > 0) exit = Math.min(exit, start / (start - end));
        }
        return enter <= exit;
    },

    // End pointer tracking and clear the trail.
    cancelFlick(pointerId) {
        const game = this.game;
        if (game.pointer === null || pointerId !== game.pointer) return;
        game.pointer = null;
        game.trailPoints.length = 0;
        game.flickPower = 0;
    },

    // Process the final sample and release pointer tracking.
    release(event) {
        const game = this.game;
        if (event.pointerId !== game.pointer || game.phase !== 'play') return;
        game.aim(event);
        game.pointer = null;
    },

    // Capture the swipe at impact so later pointer movement cannot redirect the swing.
    startFollowThrough(x, y, power) {
        this.swing = { x, y, power, time: this.game.clock };
    },

    followThroughRotation(baseRotation) {
        const swing = this.swing;
        const game = this.game;
        const settings = this.followThrough;
        if (!swing || !settings?.angle || game.phase !== 'play') {
            this.swing = null;
            return baseRotation;
        }

        const t = (game.clock - swing.time) / Math.max(0.08, settings.duration);
        if (t >= 1) {
            this.swing = null;
            return baseRotation;
        }

        // Rotate from the unswung pose each frame so the offset never accumulates.
        // Roll follows sideways motion and pitch follows vertical motion.
        const amount = t < 0.28 ? pc.math.smoothstep(0, 0.28, t) : 1 - pc.math.smoothstep(0.28, 1, t);
        const angle = settings.angle * (0.35 + 0.65 * swing.power) * amount;
        const roll = new pc.Quat().setFromAxisAngle(game.viewCamera.forward, angle * swing.x);
        const pitch = new pc.Quat().setFromAxisAngle(game.viewCamera.right, angle * swing.y);
        return roll.mul(pitch).mul(baseRotation);
    },

    // Track the pointer in depth, keep the racket above court, and ease it back to rest.
    updateRacket(dt, snap = false) {
        if (dt > 0) {
            this.steerReturn();
            this.aimFrame = (this.aimFrame ?? 0) + 1;
        }
        const game = this.game;
        const rest = game.racket.parent;
        const previousBase = this.baseRotation ?? game.racket.getRotation();
        let position = rest.getPosition();
        let rotation = rest.getRotation();
        const tracking = game.phase === 'play' && game.pointer !== null;
        let pointerRay;
        if (tracking) {
            const canvas = game.app.graphicsDevice.canvas.getBoundingClientRect();
            const x = game.pointerSample.x - canvas.left;
            const y = game.pointerSample.y - canvas.top;
            const origin = game.viewCamera.getPosition();
            const ray = game.camera.screenToWorld(x, y, 1).sub(origin);
            pointerRay = ray;
            // A low pointer draws the racket back. An upward swipe reaches into court.
            const reach = pc.math.clamp((y / canvas.height - 0.58) * 4, -1, 1);
            const ballDepth = pc.math.clamp(game.ball.getPosition().z, game.contact.z - 1, game.contact.z + 1);
            const desiredDepth = ballDepth + reach * 0.85;
            const currentDepth = game.racket.getPosition().z +
                previousBase.transformVector(new pc.Vec3(0, 1.05, 0)).z * game.racket.getWorldTransform().getScale().y;
            const depth = snap ? desiredDepth : pc.math.lerp(currentDepth, desiredDepth, 1 - Math.exp(-dt * 16));
            const side = x < canvas.width / 2 ? -1 : 1;
            const pose = new pc.Quat().setFromEulerAngles(-11, side * 25, -side * 28);
            rotation = snap ? pose : new pc.Quat().slerp(previousBase, pose, 1 - Math.exp(-dt * 24));
            if (Math.abs(ray.z) > 0.0001) {
                const face = new pc.Vec3().copy(origin).add(ray.mulScalar((depth - origin.z) / ray.z));
                position = face.sub(rotation.transformVector(new pc.Vec3(0, 1.05, 0)).mulScalar(game.racket.getWorldTransform().getScale().y));
            }
        } else if (game.phase === 'title') {
            rotation = new pc.Quat().mul2(rotation, new pc.Quat().setFromEulerAngles(0, 10 * Math.sin(game.clock * 0.55), 0));
        }
        const blend = tracking ? 1 : 1 - Math.exp(-dt * 3 / Math.max(0.08, game.shot.swing));
        position = new pc.Vec3().lerp(game.racket.getPosition(), position, blend);
        this.baseRotation = new pc.Quat().slerp(previousBase, rotation, blend);
        rotation = this.followThroughRotation(this.baseRotation);

        // Test the rotated box parts so the grip and frame stay above the court.
        const scale = game.racket.getWorldTransform().getScale();
        const right = rotation.transformVector(new pc.Vec3(1, 0, 0));
        const up = rotation.transformVector(new pc.Vec3(0, 1, 0));
        const forward = rotation.transformVector(new pc.Vec3(0, 0, 1));
        let clearance = 0;
        for (const part of game.racket.children) {
            if (part === game.racketHitbox) continue;
            const centre = part.getLocalPosition();
            const size = part.getLocalScale();
            const y = right.y * centre.x * scale.x + up.y * centre.y * scale.y + forward.y * centre.z * scale.z;
            const halfHeight = (Math.abs(right.y * size.x * scale.x) +
                Math.abs(up.y * size.y * scale.y) + Math.abs(forward.y * size.z * scale.z)) * 0.5;
            clearance = Math.max(clearance, halfHeight - y);
        }
        // Clearance is the pivot height required by the lowest rotated part.
        const lift = clearance + 0.02 - position.y;
        if (lift > 0) {
            if (pointerRay && pointerRay.y < -0.0001) {
                // Every position on this ray maps to the same screen pixel.
                // Sliding along it clears the floor without shifting the face off the pointer.
                position.add(pointerRay.mulScalar(lift / pointerRay.y));
            } else {
                position.y += lift;
            }
        }
        game.racket.setPosition(position);
        game.racket.setRotation(rotation);
    }
});
