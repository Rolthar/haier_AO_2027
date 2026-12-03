// script version: 1.23
var Target = pc.createScript('target');

Target.attributes.add('FX', {
    type: 'json',
    schema:
        [
            {
                name: 'winParticle',
                title: 'Score Up Particle',
                type: 'asset',
                assetType: 'template',
                description: 'Template to fire at the location of win impact',
            },
        ]
});
Target.attributes.add('Settings', {
    type: 'json',
    schema:
        [
                {
                name: 'score',
                title: 'Reward Score',
                type: 'number',
                default: 6,
                description: 'Score amount to fire to gm:updateScore',
            },
            {
                name: 'scoreLoss',
                title: 'Punishment Score',
                type: 'number',
                default: -2,
                description: 'Score loss to fire to gm:updateScore',

            },
            {
                name: 'destroyOther',
                title: 'Destroy Projectile',
                type: 'boolean',
                deafault: true,
                description: 'Destroy the colliing projectile on enter',
            },
            {
                name: 'tag',
                title: 'Projectile Tag',
                type: 'string',
                description: 'Tag of the projectile',
            },
            {
                name: 'removeTag',
                title: 'Remove Tag',
                type: 'boolean',
                default: false,
                description: 'Remove the tag on the projectile after colliding',
            },
        ]
});

Target.prototype.initialize = function() {
    this.manager = this.entity.parent.script.targetManager;
    this.targetColliders = this.entity.findByTag('Col');
    this.enemyColliders = this.entity.findByTag('eCol');
    this.renderers = this.entity.findByTag('geo');
    this.animators = this.entity.findByTag('anim');

    if (this.targetColliders != null) {
        this.targetColliders.forEach((e) => e.collision.on("triggerenter", this.targetHit, this));
    }

    if (this.enemyColliders != null) {
        this.enemyColliders.forEach((e) => e.collision.on("triggerenter", this.enemyHit, this));
    }

    Target.allTargets = Target.allTargets ?? [];
    Target.allTargets.push(this);
};

Target.prototype.disableTarget = function() {
    this.app.fire("target:disabled", { name: this.entity.name, pos: this.entity.getPosition() });

    if (this.renderers != null) {
        this.renderers.forEach((e) => e.render.enabled = false);
    }

    if (this.enemyColliders != null) {
        this.enemyColliders.forEach((e) => e.collision.enabled = false);
    }

    if (this.targetColliders != null) {
        this.targetColliders.forEach((e) => e.collision.enabled = false);
    }
    if (this.animators != null) {
        this.animators.forEach((e) => e.enabled = false);
    }
};

Target.prototype.enableTarget = function() {
    this.app.fire("target:enabled", { name: this.entity.name, pos: this.entity.getPosition() });

    if (this.renderers != null) 
    {
        this.renderers.forEach((e) => e.render.enabled = true);
    }

    if (this.enemyColliders != null) 
    {
        this.enemyColliders.forEach((e) => e.collision.enabled = true);

    }

    if (this.targetColliders != null) {
        this.targetColliders.forEach((e) => e.collision.enabled = true);
    }

    if (this.animators != null) {
        this.animators.forEach((e) => e.enabled = true);
    }
};

Target.prototype.destroyTarget = function() {
    this.app.fire("target:destroyed", { name: this.entity.name, pos: this.entity.getPosition() });

    this.entity.destroy();
};

Target.prototype.enemyHit = function (other) {
    if (other.tags.has(this.Settings.tag)) {
        if (this.Settings.removeTag == true) {
            other.tags.remove(this.Settings.tag);
        }
        console.log("Enemy " + this.entity + " hit");
        this.manager.enemyHit();
        this.app.fire('tm:enemyHit');
        this.app.fire("gm:updateScore", 0);

        if (this.Settings.destroyOther == true) {
            other.destroy();
        }
    }
};

Target.prototype.targetHit = function(other) {
    if (other.tags.has(this.Settings.tag))
    {
        console.log("Target " + this.entity + " hit");

        if(this.Settings.removeTag == true)
        {
            other.tags.remove(this.Settings.tag);
        }

        if(this.FX.winParticle != null)
        {
            var particle = this.FX.winParticle.resource.instantiate();
            this.app.root.addChild(particle);
            particle.setPosition(other.getPosition());
        }

        other.scored = true;
        
        if(this.Settings.destroyOther == true)
        {
            other.destroy();
        }

        if (other.name == "RootNode") {
            other.script.aflBall.scored = true;
        }

        this.app.fire("gm:updateScore", this.Settings.score);
        this.app.fire('tm:targetHit', {target: this, other: other });
        this.manager.targetHit();
    }
};

// swap method called for script hot-reloading
// inherit your script state here
// Target.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/