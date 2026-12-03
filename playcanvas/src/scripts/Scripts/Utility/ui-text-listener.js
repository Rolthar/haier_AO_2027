var UiTextListener = pc.createScript('uiTextListener');

UiTextListener.attributes.add('Settings', {
    type: 'json',
    schema: 
    [
        {
            name: 'textEvent',
            title: 'Text Event',
            type: 'string',
            description: "Event with value for UI to update",
        },
         {
            name: 'textEntity',
            title: 'Text Entity',
            type: 'entity',
            description: "Only needs to be set if not on entity.",
        },
    ]
});

// initialize code called once per entity
UiTextListener.prototype.initialize = function() {
    this.app.on(this.Settings.textEvent, this.updateText, this);
};

UiTextListener.prototype.updateText = function(val) {

    if (this.Settings.textEntity.element.text) {
        this.Settings.textEntity.element.text = val;
    } else {
        if (this.entity.element.text) {
            this.entity.element.text = val;
        }
    } 
};
