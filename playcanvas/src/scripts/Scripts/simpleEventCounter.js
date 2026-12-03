var SimpleEventCounter = pc.createScript('simpleEventCounter');
SimpleEventCounter.attributes.add('eCounter',{type: 'string', title:'Event Counter',
description: 'The event to listen to that will make the counter go up'});

SimpleEventCounter.attributes.add('rCounter',{type: 'string', title:'Reset Counter',
description: 'The event to listen to that will make the counter reset'});

SimpleEventCounter.attributes.add('event',{type: 'string', title:'Fire Event', default: 'sec:counterReached',
description: 'The event that will fire after reaching the counterMax'});

SimpleEventCounter.attributes.add('rEvent',{type: 'string', title:'Reset Event', default: 'sec:counterReset',
description: 'The event that will fire after resetting the counter'});

SimpleEventCounter.attributes.add('counterMax',{type: 'number', default: 3, title:'Number to count to',
description: 'When this number is reached, your event will be fired'});


// initialize code called once per entity
SimpleEventCounter.prototype.initialize = function() {
    this.app.on(this.eCounter, this.countUp, this);
    this.app.on(this.rCounter, this.resetCount, this);

    this.counter = 0;
    this.counterComplete = false;
};

SimpleEventCounter.prototype.countUp = function() {
    this.counter += 1;

    if(this.counter >= this.counterMax)
    {
        if(this.counterComplete != true)
        {
            this.app.fire(this.event, this.counter);
            console.log('Fired counterComplete');
            this.counterComplete = true;
        }
    }
};

SimpleEventCounter.prototype.resetCount = function() {
    this.counter = 0;
    this.counterComplete = false;
    this.app.fire(this.rEvent, this.counter);
    console.log('Fired counterReset');
};

// swap method called for script hot-reloading
// inherit your script state here
// SimpleEventCounter.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/