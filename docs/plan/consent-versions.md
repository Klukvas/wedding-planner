# Dietary consent versions

A dietary note stores the name of the consent text that was on the screen (`consentVersion`), its language (`consentLocale`) and the form it came from (`consentSource`). Names live only in `packages/core/src/guests/consent-versions.ts`; the texts live in the message files and are listed below.

- **Guest reply form.** The text names a studio team when one takes part (`guest-studio-2`) and otherwise says that one joining later will see the note (`guest-2`). A page that cannot tell shows the studio text. The language is the reply's `locale`.
- **Couple's household form.** `couple-2`, in the language of the screen.
- **Older pages** send no name. The note is stored as `1` with the language used before named texts: the reply's for a guest, the account's for the couple. `1` says nothing about the exact wording. A form never sends `1` itself.
- **Refusal.** A name that is not on the list of that form, including `1`, gives `409 consent_text_changed` and stores nothing. The check runs before the stored note is compared, so a refusal never tells whether a text matched. The message asks to refresh the page, enter the note again and tick the box: a typed note is never kept over a refresh.
- **Unchanged text.** Sending the stored text again keeps the existing record, its version and its time. Existing records are never rewritten.

## Changing a text

Every change of wording gets a new name and ships in two releases.

1. Add the new name next to the old one on that form's list, change the texts in all three languages, add the new hashes to `apps/api/test/unit/consent-texts.test.ts` and add the texts here. A page opened before the release can still save, and its note keeps the name it showed.
2. In the next release, take the old name off the list. Keep its texts and hashes here.

A rollback needs nothing: an older API stores `1`.

## `guest-2`

Family invitation link, no studio connected when the form was shown.

### uk

- **Label** Алергії, медичні чи релігійні обмеження в їжі
- **Checkbox** Я погоджуюся на використання цих даних для організації харчування на цьому весіллі. Я відповідаю за вказаних людей, і вони згодні.
- **Hint** Ці дані бачать пара й помічники з доступом до відомостей про харчування. Якщо згодом долучиться студія, її команда теж матиме доступ. Поки діє запрошення, ви можете відкликати згоду на сторінці відповіді, навіть після завершення приймання відповідей.
- **Warning** Без позначки згоди цей текст не буде збережено.

### pl

- **Label** Alergie, diety medyczne lub religijne
- **Checkbox** Zgadzam się na wykorzystanie tych informacji do zaplanowania posiłków na tym weselu. Odpowiadam za wskazane osoby, a one wyrażają na to zgodę.
- **Hint** Te informacje widzą para młoda i pomocnicy z dostępem do danych o diecie. Jeśli później dołączy studio, jego zespół też uzyska dostęp. Dopóki zaproszenie jest aktywne, można wycofać zgodę na stronie odpowiedzi, nawet po terminie.
- **Warning** Bez zaznaczonej zgody ten tekst nie zostanie zapisany.

### en

- **Label** Allergies, medical or religious dietary needs
- **Checkbox** I agree to this information being used to plan the food at this wedding. I am responsible for the people named, and they agree.
- **Hint** The couple and helpers with access to dietary information can see these details. If a studio joins later, its team will also have access. While your invitation is active, you can withdraw consent on the reply page, even after the deadline.
- **Warning** Without your consent this text will not be saved.

## `guest-studio-2`

Family invitation link, studio connected or connection information unavailable.

### uk

- **Label** Алергії, медичні чи релігійні обмеження в їжі
- **Checkbox** Я погоджуюся на використання цих даних для організації харчування на цьому весіллі. Я відповідаю за вказаних людей, і вони згодні.
- **Hint** Ці дані бачать пара, команда студії, яка організовує весілля, і помічники з доступом до відомостей про харчування. Якщо згодом долучиться інша студія, її команда теж матиме доступ. Поки діє запрошення, ви можете відкликати згоду на сторінці відповіді, навіть після завершення приймання відповідей.
- **Warning** Без позначки згоди цей текст не буде збережено.

### pl

- **Label** Alergie, diety medyczne lub religijne
- **Checkbox** Zgadzam się na wykorzystanie tych informacji do zaplanowania posiłków na tym weselu. Odpowiadam za wskazane osoby, a one wyrażają na to zgodę.
- **Hint** Te informacje widzą para młoda, zespół studia organizującego wesele i pomocnicy z dostępem do danych o diecie. Jeśli później dołączy inne studio, jego zespół też uzyska dostęp. Dopóki zaproszenie jest aktywne, można wycofać zgodę na stronie odpowiedzi, nawet po terminie.
- **Warning** Bez zaznaczonej zgody ten tekst nie zostanie zapisany.

### en

- **Label** Allergies, medical or religious dietary needs
- **Checkbox** I agree to this information being used to plan the food at this wedding. I am responsible for the people named, and they agree.
- **Hint** The couple, the studio team planning the wedding and helpers with access to dietary information can see these details. If another studio joins later, its team will also have access. While your invitation is active, you can withdraw consent on the reply page, even after the deadline.
- **Warning** Without your consent this text will not be saved.

## `couple-2`

Dashboard confirmation, with or without a studio.

### uk

- **Label** Харчування й алергії
- **Hint** Наприклад, без горіхів. Ці дані бачать пара, помічники з відповідним доступом і команда студії, яка долучилася до весілля або долучиться згодом.
- **Checkbox** Підтверджую, що гість або той, хто за нього відповідає, дав явну згоду на збереження цих даних для організації харчування на весіллі.

### pl

- **Label** Dieta i alergie
- **Hint** Na przykład bez orzechów. Te informacje widzą para młoda, pomocnicy z odpowiednim dostępem i zespół studia, które organizuje wesele lub dołączy później.
- **Checkbox** Potwierdzam, że gość lub osoba za niego odpowiedzialna wyraźnie zgadza się na zapisanie tych informacji w celu zaplanowania posiłków na weselu.

### en

- **Label** Diet and allergies
- **Hint** For example, no nuts. The couple, helpers with the right access and the team of any studio involved now or later can see these details.
- **Checkbox** I confirm that the guest or the person responsible for them has explicitly agreed to these details being recorded to plan the wedding meals.
