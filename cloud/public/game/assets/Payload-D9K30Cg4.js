/* helper class NOT a component script */
var Payload = {};

// initialize code called once per entity
Payload.initialize = function() {
    this.app = pc.app;
    this.history = [];

    /*
        End
        Bowl
        Hit
        Catch
        Miss
        Out
        Score
        Runs

        NEXT
        Scoring + Positions
     */
    this.startAt = new Date();
	window.document.addEventListener("visibilitychange", function()
	{
		if (document.hidden) 
		{
			this.store("document:unfocus", null);
		} 
		else  
		{
			this.store("document:focus", null);
		}
	}.bind(this), false);
    this.app.on("bm:bowlerSpawn", function( details) { this.store("bm:bowlerSpawn", details); }.bind(this));

    this.app.on("tm:enableTargetIndex", function( details) { this.store("tm:enableTargetIndex", details); }.bind(this));

    this.app.on("bm:inSwingerBall", function( details) { this.store("bm:inSwingerBall", details); }.bind(this));
    this.app.on("bm:outSwingerBall", function( details) { this.store("bm:outSwingerBall", details); }.bind(this));
    this.app.on("bm:bouncerBall", function( details) { this.store("bm:bouncerBall", details); }.bind(this));
   
    this.app.on("gm:streak_set", function( details) { this.store("gm:streak_set", details); }.bind(this));
    this.app.on("gm:finalSixStreak_set", function( details) { this.store("gm:finalSixStreak_set", details); }.bind(this));
    this.app.on("gm:UIBall", function( details) { this.store("gm:UIBall", details); }.bind(this));

    this.app.on("target:enabled", function( details) { this.store("target:enabled", details); }.bind(this));
    this.app.on("target:disabled", function( details) { this.store("target:disabled", details); }.bind(this));
    this.app.on("target:destroyed", function( details) { this.store("target:destroyed", details); }.bind(this));


    this.app.on("gm:gameMode", function( details) { this.store("gm:gameMode", details); }.bind(this));
    this.app.on("gm:updateScore", function( details) { this.store("gm:updateScore", details); }.bind(this));
    this.app.on("gm:pause", function( details) { this.store("gm:pause", details); }.bind(this));
    this.app.on("gm:resume", function( details) { this.store("gm:resume", details); }.bind(this));
    this.app.on("gm:gameOver", function( details) { this.store("gm:gameOver", details); }.bind(this));
    this.app.on("gm:tutorialStart", function( details) { this.store("gm:tutorialStart", details); }.bind(this));
    this.app.on("tm:tutorialOver", function( details) { this.store("tm:tutorialOver", details); }.bind(this));
    this.app.on("ss:slingPull", function( details) { this.store("ss:slingPull", details); }.bind(this));
    this.app.on("ss:cancel", function( details) { this.store("ss:cancel", details); }.bind(this));
    this.app.on("ss:release", function( details) { this.store("ss:release", details); }.bind(this));
    this.app.on("player:bigSwing", function( details) { this.store("player:bigSwing", details); }.bind(this));
    this.app.on("player:hit", function( detailsRaw) 
	{ 
		var details = {
			name: detailsRaw.name,
			position: detailsRaw.position.clone(),
			angularVelocity: detailsRaw.rigidbody.angularVelocity.clone(),
			linearVelocity: detailsRaw.rigidbody.linearVelocity.clone(),
			mass: detailsRaw.rigidbody.mass,
		};
		this.store("player:hit", details); 
	}.bind(this));
	this.app.on("player:hit_impulse", function( detailsRaw) 
	{
		// comment
		var details = {
			name: detailsRaw.name,
			position: detailsRaw.position.clone(),
			angularVelocity: detailsRaw.rigidbody.angularVelocity.clone(),
			linearVelocity: detailsRaw.rigidbody.linearVelocity.clone(),
			mass: detailsRaw.rigidbody.mass,
		};
		this.store("player:hit_impulse", details); 
	}.bind(this));
    this.app.on("player:miss", function( detailsRaw) 
	{ 
		var details = {
			name: detailsRaw.entity.name,
			position: detailsRaw.entity.position.clone(),
			angularVelocity: detailsRaw.entity.rigidbody.angularVelocity.clone(),
			linearVelocity: detailsRaw.entity.rigidbody.linearVelocity.clone(),
			mass: detailsRaw.entity.rigidbody.mass,
		};
		this.store("player:miss", details); 
	}.bind(this));
    this.app.on("player:bigSwing", function( details) { this.store("player:bigSwing", details); }.bind(this));
    this.app.on("tm:enemyHit", function( details) { this.store("tm:enemyHit/catcher", details); }.bind(this));
    this.app.on("tm:targetHit", function( detailsRaw ) 
	{
		console.log(">>> tm:targetHit", detailsRaw);
		var details = {
			target: {
				name: detailsRaw.target.entity.name,
				position: detailsRaw.target.entity.position.clone(),
			},
			other: {
				name: detailsRaw.other.name,
				position: detailsRaw.other.position.clone(),
				angularVelocity: detailsRaw.other.rigidbody.angularVelocity.clone(),
				linearVelocity: detailsRaw.other.rigidbody.linearVelocity.clone(),
				mass: detailsRaw.other.rigidbody.mass,
			}
		};
		this.store("tm:targetHit", details); 
	}.bind(this));
    this.app.on("ball:moved", function( details) { this.store("ball:moved", details); }.bind(this));

    //this.app.on("aaaaaaaaaaaaaa", function( details) { this.store("aaaaaaaaaaaaaa", details); }.bind(this));
};

Payload.logToConsole = function()
{
    // hack
    console.log(" ##################### Payload ##################### ");
    for(var i = 0; i < Payload.history.length; i++)
    {
        let row = Payload.history[i];
        console.log(row.at, row.s, row.event, row.details);
    }
    console.log(" ##################### ./Payload ##################### ");
};

Payload.store = function(eventId, details) {

	if(	details != null
		&& typeof details == "object"
		&& details.constructor != null
		&& details.constructor.name == "Entity")
	{
		// simplify
		details = 
		{
			position: details.position.clone(),
			eulerAngles: details.eulerAngles.clone(),
			name: details.name,
		};
	}
	
    let d = new Date();
    this.history.push({ at: d.valueOf(), s: Math.floor(Math.abs(d - this.startAt) / 1000), "event": eventId, details: details });
};

Payload.signResult = function(finalScore)
{
    var payload = btoa(JSON.stringify(
		{ 
			finalScore: finalScore, 
			history: this.history
		}));
    var secret = "93lVCcadnijrEMaLVX1Mi95AhUZjTtU6DbHDUAsXPhozvySKaqXg5vNBiomwEAn7v4xnW5m_GJe31l3A";
    var hash = sha256(payload + secret);
    return payload + "." + hash;
};

var sha256 = function sha256(ascii) {
	function rightRotate(value, amount) {
		return (value>>>amount) | (value<<(32 - amount));
	};
	
	var mathPow = Math.pow;
	var maxWord = mathPow(2, 32);
	var lengthProperty = 'length'
	var i, j; // Used as a counter across the whole file
	var result = ''

	var words = [];
	var asciiBitLength = ascii[lengthProperty]*8;
	
	//* caching results is optional - remove/add slash from front of this line to toggle
	// Initial hash value: first 32 bits of the fractional parts of the square roots of the first 8 primes
	// (we actually calculate the first 64, but extra values are just ignored)
	var hash = sha256.h = sha256.h || [];
	// Round constants: first 32 bits of the fractional parts of the cube roots of the first 64 primes
	var k = sha256.k = sha256.k || [];
	var primeCounter = k[lengthProperty];
	/*/
	var hash = [], k = [];
	var primeCounter = 0;
	//*/

	var isComposite = {};
	for (var candidate = 2; primeCounter < 64; candidate++) {
		if (!isComposite[candidate]) {
			for (i = 0; i < 313; i += candidate) {
				isComposite[i] = candidate;
			}
			hash[primeCounter] = (mathPow(candidate, .5)*maxWord)|0;
			k[primeCounter++] = (mathPow(candidate, 1/3)*maxWord)|0;
		}
	}
	
	ascii += '\x80' // Append Ƈ' bit (plus zero padding)
	while (ascii[lengthProperty]%64 - 56) ascii += '\x00' // More zero padding
	for (i = 0; i < ascii[lengthProperty]; i++) {
		j = ascii.charCodeAt(i);
		if (j>>8) return; // ASCII check: only accept characters in range 0-255
		words[i>>2] |= j << ((3 - i)%4)*8;
	}
	words[words[lengthProperty]] = ((asciiBitLength/maxWord)|0);
	words[words[lengthProperty]] = (asciiBitLength)
	
	// process each chunk
	for (j = 0; j < words[lengthProperty];) {
		var w = words.slice(j, j += 16); // The message is expanded into 64 words as part of the iteration
		var oldHash = hash;
		// This is now the undefinedworking hash", often labelled as variables a...g
		// (we have to truncate as well, otherwise extra entries at the end accumulate
		hash = hash.slice(0, 8);
		
		for (i = 0; i < 64; i++) {
			var i2 = i + j;
			// Expand the message into 64 words
			// Used below if 
			var w15 = w[i - 15], w2 = w[i - 2];

			// Iterate
			var a = hash[0], e = hash[4];
			var temp1 = hash[7]
				+ (rightRotate(e, 6) ^ rightRotate(e, 11) ^ rightRotate(e, 25)) // S1
				+ ((e&hash[5])^((~e)&hash[6])) // ch
				+ k[i]
				// Expand the message schedule if needed
				+ (w[i] = (i < 16) ? w[i] : (
						w[i - 16]
						+ (rightRotate(w15, 7) ^ rightRotate(w15, 18) ^ (w15>>>3)) // s0
						+ w[i - 7]
						+ (rightRotate(w2, 17) ^ rightRotate(w2, 19) ^ (w2>>>10)) // s1
					)|0
				);
			// This is only used once, so *could* be moved below, but it only saves 4 bytes and makes things unreadble
			var temp2 = (rightRotate(a, 2) ^ rightRotate(a, 13) ^ rightRotate(a, 22)) // S0
				+ ((a&hash[1])^(a&hash[2])^(hash[1]&hash[2])); // maj
			
			hash = [(temp1 + temp2)|0].concat(hash); // We don't bother trimming off the extra ones, they're harmless as long as we're truncating when we do the slice()
			hash[4] = (hash[4] + temp1)|0;
		}
		
		for (i = 0; i < 8; i++) {
			hash[i] = (hash[i] + oldHash[i])|0;
		}
	}
	
	for (i = 0; i < 8; i++) {
		for (j = 3; j + 1; j--) {
			var b = (hash[i]>>(j*8))&255;
			result += ((b < 16) ? 0 : '') + b.toString(16);
		}
	}
	return result;
};


// init
Payload.initialize();