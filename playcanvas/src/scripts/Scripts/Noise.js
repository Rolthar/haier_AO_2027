var Noise = pc.createScript('noise');
Noise.attributes.add('speedMulti',{type:'number', default: 1, title:'Speed Multiplier'});

Noise.attributes.add('speedX',{type:'number', default: 1, title:'X Speed'});
Noise.attributes.add('speedY',{type:'number', default: 1, title:'Y Speed'});
Noise.attributes.add('speedZ',{type:'number', default: 1, title:'Z Speed'});

Noise.attributes.add('magMulti',{type:'number', default: 1, title:'Magnitude Multiplier'});

Noise.attributes.add('magX',{type:'number', default: 1, title:'X Magnitude'});
Noise.attributes.add('magY',{type:'number', default: 1, title:'Y Magnitude'});
Noise.attributes.add('magZ',{type:'number', default: 1, title:'Z Magnitude'});

// initialize code called once per entity
Noise.prototype.initialize = function() {
    this.timeX = 0;
    this.timeY = 0;
    this.timeZ = 0;

    this.x = this.entity.getLocalPosition().x;
    this.y = this.entity.getLocalPosition().y;
    this.z = this.entity.getLocalPosition().z;

    this.xU = 1 * this.magX;
    this.xL = -1 * this.magX;

    this.yU = 1 * this.magY;
    this.yL = -1 * this.magY;

    this.zU = 1 * this.magZ;
    this.zL = -1 * this.magZ;
};


// update code called every frame
Noise.prototype.update = function(dt) {
    var lerp = pc.math.lerp;
    var sinTimeX = (Math.sin(this.timeX += dt * this.speedX * this.speedMulti) + 1) *0.5;
    if(sinTimeX < 0.001)
    {
        this.xU = pc.math.random(0,1) * this.magX * this.magMulti;
    }

        if(sinTimeX > 0.99)
    {
        this.xL = pc.math.random(0,-1) * this.magX * this.magMulti;
    }

    var sinTimeY = (Math.sin(this.timeY += dt * this.speedY * this.speedMulti) + 1) *0.5;
        if(sinTimeY < 0.001)
    {
        this.yU = pc.math.random(0,1) * this.magY * this.magMulti;
    }

        if(sinTimeY > 0.99)
    {
        this.yL = pc.math.random(0,-1) * this.magY * this.magMulti;
    }

    var sinTimeZ = (Math.sin(this.timeZ += dt * this.speedZ * this.speedMulti) + 1) *0.5;
        if(sinTimeZ < 0.001)
    {
        this.zU = pc.math.random(0,1) * this.magZ * this.magMulti;
    }

        if(sinTimeZ > 0.99)
    {
        this.zL = pc.math.random(0,-1) * this.magZ * this.magMulti;
    }

    this.entity.setLocalPosition
    (
    this.x + (lerp(this.xL,this.xU,sinTimeX)), // x
    this.y + (lerp(this.yL,this.yU,sinTimeY)), // y
    this.z + (lerp(this.zL,this.zU,sinTimeZ))  // z
    );
    //console.log(this.entity.getPosition());
};

// swap method called for script hot-reloading
// inherit your script state here
// Noise.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/