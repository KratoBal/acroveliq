"""The machine readers' view of a task event (Security Baseline B45, task b45-gepi-olvaso-javitas).

Since #472 the timeline gives a token reader an untrusted actor's event text framed:

    <untrusted source="task-event:<actor>">
    <the text, its security tags scrubbed>
    </untrusted>

That is right for a session reading it. A MACHINE reader compares the text with what it expects (review-ellenoriz.sh
reads its own verdict back, the merge gate parses the reviewer's verdict); on the frame it found nothing, and no web-reading
reviewer's verdict could be recorded or merged (barracuda 67587, acrobot 67590).

The unwrap is STRICT, so the frame does not become a costume a text can put on:
  - only the exact shape the server writes: the first line `<untrusted source="task-event:<actor>">`, where <actor> is the
    event's OWN actor (the actor column, not anything the text says), the last line `</untrusted>`;
  - the inner text may not hold another frame tag (the server scrubs those inside, so one standing there means the
    frame is not the server's);
  - anything else, an old unframed text included, comes back unchanged.
The unwrapped text is still the actor's text: a machine reader compares or parses it, it does not follow it.
"""

import re

_TAG = re.compile(r'</?untrusted\b')


def unwrap_event_text(text, actor):
    """The text inside the server's frame for this actor's event, or the text unchanged."""
    if not isinstance(text, str) or not isinstance(actor, str) or not actor:
        return text
    head = f'<untrusted source="task-event:{actor}">\n'
    tail = '\n</untrusted>'
    if not (text.startswith(head) and text.endswith(tail)) or len(text) < len(head) + len(tail):
        return text
    inner = text[len(head):len(text) - len(tail)]
    if _TAG.search(inner):
        return text
    return inner


def unwrap_event_data(data, actor):
    """An event's data with every string value unwrapped the same way (keys renamed by the frame stay renamed)."""
    if isinstance(data, str):
        return unwrap_event_text(data, actor)
    if isinstance(data, list):
        return [unwrap_event_data(v, actor) for v in data]
    if isinstance(data, dict):
        return {k: unwrap_event_data(v, actor) for k, v in data.items()}
    return data


def unwrap_event(item):
    """A timeline item as a machine reader needs it: an event's ref and data unwrapped by its own actor."""
    if not isinstance(item, dict) or item.get('source') != 'event':
        return item
    actor = item.get('actor')
    out = dict(item)
    out['ref'] = unwrap_event_text(item.get('ref'), actor)
    out['data'] = unwrap_event_data(item.get('data'), actor)
    return out
