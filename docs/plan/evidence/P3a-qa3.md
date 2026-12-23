# Templates and site editor: independent live and design check, round 3

Verdict: FAIL on the new focal point; interaction F1, F2 and visual F1, F3 FAIL; system, accessibility, slop PASS. 27 random two-tab runs lost no text, caption, order, album, gift, question or section. axe 0 violations.

- F1 Medium. `templates/picture.tsx:43` uses the point as an `object-position` percentage: a couple off centre is cut in half although the picture has room; in "photo" the name plate covers low faces. Centre the point, clamp to the edges, reserve the plate.
- F2 Medium. The focal point bypasses the draft engine: closing within 600 ms or an offline tap loses it while the status says saved.
- F3 Medium. Lemon, long Ukrainian names, 1440x900: the branch becomes a clipped scrap.
- F4 Low. Ticket from 768: hollow stub, the date printed three times.
- F5 Low. A template change clears the partner's accent without a word.
- F6 Low. Poster with a photo in the visible area of an iPhone 15 (393x659): the date is below the fold.
- F7 Low. A 90x120 photo is accepted without a warning.
- F8 Low. Opening envelope, long names: the letter is cut on both sides.
- F9 Low. The answer form is the same beige page after every template.
- F10 Low. `/t` on a Polish wedding has a Ukrainian tab title.

Strongest: evening, olive, monogram. Weakest: ticket on desktop.
Not covered: real devices, screen reader, performance.
