var GameManager = pc.createScript('gameManager');

GameManager.attributes.add('Entities', {
    type: 'json',
    schema: 
    [
        {
            name: 'scoreText',
            title: 'Score Text',
            type: 'entity',
        },
        {
            name: 'timerText',
            title: 'Timer Text',
            type: 'entity',
        },
        {
            name: 'finalRunsText',
            title: 'Final Runs Text Val',
            type: 'entity',
        },
        {
            name: 'sixStreakText',
            title: '6 Streak Text',
            type: 'entity',
        },
        {
            name: 'finalScoreText',
            title: 'Final Score Text Val',
            type: 'entity',
        },
    ]
});

GameManager.attributes.add('Settings', {
    type: 'json',
    schema: 
    [
        {
            name: 'startSpawnInterval',
            title: 'Start Spawn Interval',
            type: 'number',
            default: 4.5,
        },
        {
            name: 'minSpawnInterval',
            title: 'Min Spawn Interval',
            type: 'number',
            default: 3.5,
        },
        {
            name: 'timerDuration',
            title: 'Timer Duration',
            type: 'number',
            description: 'Timer duration in seconds.',
            default: 60,
        },
        {
            name: 'enableTimer',
            title: 'Enable Timer',
            type: 'boolean',
            description: 'Enable timer',
            default: false,
        },
        {
            name: 'maxBalls',
            title: 'Max Balls',
            type: 'number',
            description: 'Max Balls',
            default: 24,
        },
    ]
});

GameManager.attributes.add('ScoreDistances', {
    type: 'json',
    schema: [
        {
            name: 'distance',
            title: 'Distance',
            type: 'number',
        },
        {
            name: 'scoreAmount',
            title: 'Score Amount',
            type: 'number',
        },
    ],
    array: true
});

// initialize code called once per entity
GameManager.prototype.initialize = function() {
    this._spawnInterval = this.Settings.startSpawnInterval;
    this._score = 0;
    this._currentSixStreak = 0;
    this._finalSixStreak = 0;
    this._finalScore = 0;
    this._timeRemaining = this.Settings.timerDuration;
    this._timerRunning = false;
    this._spawnTimer = 0;
    this._gameMode = 'tutorial';
    this.app.fire("gm:gameMode", this._gameMode);
    this._ballLaunch = false;
    this._tutorialBall = true;
    this._currentBalls = this.Settings.maxBalls;
    this._paused = false;
    this._gameOver = false;

    //subcriptions
    this.app.on('gm:updateScore', this.updateScore, this);
    this.app.on('gm:start', this.startGame, this);
    this.app.on('gm:pause', this.pause, this);
    this.app.on('gm:resume', this.resume, this);
    this.app.on('gm:checkDistance', this.checkDistance, this);
    this.app.on('gm:tutorialStart', this.tutorialStart, this);
    this.app.on('tm:tutorialOver', this.tutorialEnd, this);
   
};

GameManager.prototype.tutorialEnd = function() {
    console.log("End Tutorial");
    this._ballLaunch = false;
    this.app.fire("gm:UIBall", (this._currentBalls));
};

GameManager.prototype.tutorialStart = function() {
    this._ballLaunch = true;
    this._spawnTimer = 0;
    setTimeout(function () {
        this.app.fire("bm:launchball");
    }.bind(this), 1000);
    
};

GameManager.prototype.startGame = function() {
    if (this.Settings.enableTimer){
        this._timerRunning = true;
        this.Entities.timerText.enabled = true;
    }
    this.app.fire("gm:UIBall", (this._currentBalls)); 
    this._gameMode = 'game';
    this.app.fire("gm:gameMode", this._gameMode);
//this.app.fire("bm:launchball");
    this._spawnTimer = this.Settings.startSpawnInterval - 1;
    this._ballLaunch = true;
    this._tutorialBall = false;
    
};

GameManager.prototype.pause = function(){
    this._paused = true;
     setTimeout(function () {
            this.resume();
    }.bind(this), 1000);
};


GameManager.prototype.resume = function(){
    this._paused = false;
};


// update code called every frame
GameManager.prototype.update = function(dt) {

    // if (this._timerRunning) {
    //     if (this._timeRemaining > 0) {
    //         this._timeRemaining -= dt;
    //         console.log("Timer");
    //     } else {
    //         this._timeRemaining = 0;
    //         this._timerRunning = false;
    //         this.gameOver();
    //     }
    //     this.displayTime();
    // }

    
    if (!this._paused) this._spawnTimer += dt;
    if (this._spawnTimer >= this._spawnInterval && this._timeRemaining > 2 && this._ballLaunch && this._gameMode != 'tutorial') {
        this.launchBall();
        if (this._tutorialBall) {
            this._ballLaunch = false;
        }
        if (this._spawnInterval > this.Settings.minSpawnInterval && this._gameMode != 'tutorial') {
            this._spawnInterval -= 0.1;
        }
        this._spawnTimer = 0;
    }
};

GameManager.prototype.launchBall = function () {
    if (this._gameMode == 'tutorial') {
        this.app.fire("bm:launchball");
    } else {
        if (this._currentBalls > 0) {
            this.app.fire("bm:launchball");
            this._currentBalls--;
            this.app.fire("gm:UIBall", (this._currentBalls));
        } else {
            this.gameOver();
        }
    }
};

GameManager.prototype.gameOver = function() {
    if (this._gameOver) return;
    this._gameOver = true;
    console.log('######### pc.app.fire("gm:gameOver");');
    pc.app.fire("gm:gameOver");
    this.Entities.finalRunsText.element.text = this._score;
    if (this._finalSixStreak > 0){
        this.Entities.sixStreakText.element.text = this._finalSixStreak;
        this._finalScore = this._score * this._finalSixStreak;
    }else{
        this._finalScore = this._score;
    }
    this.Entities.finalScoreText.element.text = this._finalScore;
    console.log('######### this.submitScore(this._finalScore)');
    //this.submitScore(this._finalScore); 
    console.log("GameOver");
};

GameManager.prototype.submitScore = function(score) {
   /* window.parent.postMessage({
        "event": "postScore",
        "score": score,
        "category": null,
        "player_name": null,
        "payload": null
    }, "*"); 

     window.parent.postMessage({
        "event": "postScorePayload",
        "score": score,
        "category": null,
        "player_name": null,
        "payload": Payload.signResult(this.score)
    }, "*"); */
};

GameManager.prototype.displayTime = function() {
    if (this.Entities.timerText)
    {
        var roundedTime = Math.floor(this._timeRemaining);
        this.Entities.timerText.element.text = roundedTime;
    }
};

GameManager.prototype.updateScore = function(score) {
    if (this._gameMode != 'tutorial') {
        console.log("Score: " + score);
        this._score += score;
        pc.app.fire("gm:score"+score);
        if (this.Entities.scoreText) {
            this.Entities.scoreText.element.text = this._score;
        }
        if (score >= 4) {
            this._currentSixStreak++;
            pc.app.fire("gm:streak_set", this._currentSixStreak);
            if(this._currentSixStreak > this._finalSixStreak){
                this._finalSixStreak = this._currentSixStreak;
                pc.app.fire("gm:finalSixStreak_set", this._finalSixStreak);
            }
        }else{
            this._currentSixStreak = 0;
            pc.app.fire("gm:streak_set", this._currentSixStreak);
        }
    }
};

GameManager.prototype.checkDistance = function(distance) {
    if (this.ScoreDistances.length > 0) {
        for (var i = 0; i<this.ScoreDistances.length; i++){
            if (distance < this.ScoreDistances[i].distance) {
                this.updateScore(this.ScoreDistances[i].scoreAmount);
                break;
            }
        }
    }
};

// swap method called for script hot-reloading
// inherit your script state here
// GameManager.prototype.swap = function(old) { };

// to learn more about script anatomy, please read:
// https://developer.playcanvas.com/en/user-manual/scripting/