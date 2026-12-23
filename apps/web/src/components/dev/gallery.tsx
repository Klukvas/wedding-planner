'use client';

// Developer-only page: sample strings stay here and never reach the dictionaries.
import {
  Copy,
  Download,
  Lock,
  MoreHorizontal,
  Pencil,
  Plus,
  RotateCw,
  Send,
  Trash2,
  Upload,
} from 'lucide-react';
import { useState, type ReactNode } from 'react';
import { Sprig } from '@/components/botanical/olive-branch';
import { Monogram } from '@/components/ui/avatar';
import { Badge, ResponseStatus, Tag } from '@/components/ui/badge';
import { Button, TextLink } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Chip, ChipGroup } from '@/components/ui/chips';
import { DateField, TimeField } from '@/components/ui/date-time';
import { ConfirmDialog, Dialog, DialogClose } from '@/components/ui/dialog';
import { EmptyState } from '@/components/ui/empty-state';
import { Field } from '@/components/ui/field';
import { IconButton } from '@/components/ui/icon-button';
import { InlineError, Notice } from '@/components/ui/inline-error';
import { Input, PasswordInput, PhoneInput, SearchInput, Textarea } from '@/components/ui/input';
import { Menu, MenuItem, MenuSeparator } from '@/components/ui/menu';
import { Meter } from '@/components/ui/meter';
import { PageHeader, SectionHeading } from '@/components/ui/page-header';
import { Popover } from '@/components/ui/popover';
import { RadioGroup } from '@/components/ui/radio-group';
import { Segmented } from '@/components/ui/segmented';
import { Select } from '@/components/ui/select';
import { Sheet } from '@/components/ui/sheet';
import { Skeleton } from '@/components/ui/skeleton';
import { Stepper } from '@/components/ui/stepper';
import { Switch } from '@/components/ui/switch';
import {
  GroupRow,
  SelectionBar,
  SkeletonRows,
  Table,
  TableHead,
  Td,
  Th,
  Tr,
} from '@/components/ui/table';
import { Tab, TabList, TabPanel, Tabs } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { Tooltip } from '@/components/ui/tooltip';

function Block({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="border-t border-line-strong py-8">
      <SectionHeading title={title} className="mb-5" />
      <div className="grid grid-cols-1 gap-4">{children}</div>
    </section>
  );
}

const Row = ({ children }: { children: ReactNode }) => (
  <div className="flex flex-wrap items-center gap-3">{children}</div>
);
const Columns = ({ children }: { children: ReactNode }) => (
  <div className="grid items-start gap-4 md:grid-cols-3">{children}</div>
);

const meals = [
  { value: 'zander', label: 'Судак із зеленим маслом' },
  { value: 'duck', label: 'Качка з яблуками' },
  { value: 'kids', label: 'Дитяче меню' },
  { value: 'none', label: 'Без страви', disabled: true },
];

export function Gallery() {
  const toast = useToast();
  const [answer, setAnswer] = useState<'yes' | 'no' | null>('yes');
  const [empty, setEmpty] = useState<'yes' | 'no' | null>(null);
  const [view, setView] = useState<'list' | 'plan'>('list');
  const [seats, setSeats] = useState(10);
  const [chip, setChip] = useState('unsent');
  const [role, setRole] = useState<'couple' | 'organiser'>('couple');
  const [query, setQuery] = useState('Ковальчук');
  const [sort, setSort] = useState<'ascending' | 'descending'>('ascending');
  const [selected, setSelected] = useState(true);

  return (
    <main className="mx-auto max-w-5xl px-4 py-8 md:px-10">
      <PageHeader
        title="Примітиви"
        description="Усі стани з design/system.md. Ґанок, їжак, єнот, Łódź, żółć."
        actions={
          <>
            <Button icon={Upload}>Імпорт</Button>
            <Button variant="primary" icon={Plus}>
              Додати родину
            </Button>
          </>
        }
      />

      <Block title="Кнопки">
        <Row>
          <Button variant="primary">Надіслати</Button>
          <Button>Переглянути</Button>
          <Button variant="quiet">Скасувати</Button>
          <Button variant="destructive" icon={Trash2}>
            Видалити
          </Button>
          <Button variant="danger">Видалити гостя</Button>
          <TextLink href="/dev/ui">Усі гості</TextLink>
        </Row>
        <Row>
          <Button variant="primary" disabled>
            Вимкнена
          </Button>
          <Button disabled>Вимкнена</Button>
          <Button variant="primary" loading>
            Надсилаємо
          </Button>
          <Button icon={Download} loading>
            Експорт
          </Button>
        </Row>
        <Row>
          <Button size="xs">xs 28</Button>
          <Button size="sm">sm 32</Button>
          <Button size="md">md 40</Button>
          <Button size="lg">lg 48</Button>
          <Button size="guest" variant="primary">
            Гостьова 52
          </Button>
        </Row>
        <Row>
          <IconButton icon={Pencil} label="Редагувати" />
          <IconButton icon={Lock} label="Заблокувати" active />
          <IconButton icon={RotateCw} label="Повернути" disabled />
          <IconButton icon={Copy} label="Копіювати" loading />
          <Tooltip content="Скопіювати стіл" shortcut="Ctrl D">
            <IconButton icon={Copy} label="Скопіювати стіл" />
          </Tooltip>
        </Row>
      </Block>

      <Block title="Поля">
        <Columns>
          <Field label="Ім’я гостя" hint="Як написати на картці">
            <Input defaultValue="Олена Ковальчук" />
          </Field>
          <Field label="E-mail" error="Перевірте адресу: має бути щось на кшталт name@example.com.">
            <Input type="email" defaultValue="olena@" />
          </Field>
          <Field label="Сторона" optional>
            <Input disabled placeholder="Недоступно" />
          </Field>
          <Field label="Телефон">
            <PhoneInput />
          </Field>
          <Field label="Пароль">
            <PasswordInput defaultValue="demo-wedding" autoComplete="off" />
          </Field>
          <SearchInput
            aria-label="Пошук гостей"
            placeholder="Ім’я, родина або телефон"
            value={query}
            onValueChange={setQuery}
            className="self-end"
          />
          <Field label="Дата">
            <DateField defaultValue="2027-06-12" />
          </Field>
          <Field label="Час">
            <TimeField defaultValue="15:00" />
          </Field>
          <Field label="Страва">
            <Select options={meals} placeholder="Оберіть страву" />
          </Field>
          <Field label="Страва" error="Оберіть страву для Марка.">
            <Select options={meals} placeholder="Оберіть страву" />
          </Field>
          <Field label="Страва">
            <Select options={meals} defaultValue="duck" disabled />
          </Field>
          <Field label="Кілька слів для пари">
            <Textarea placeholder="Наприклад: приїдемо трохи раніше" />
          </Field>
        </Columns>
      </Block>

      <Block title="Вибір">
        <Columns>
          <div>
            <Checkbox label="Потрібен трансфер" hint="Автобус о 13:30" defaultChecked />
            <Checkbox label="Потрібне місце на ніч" />
            <Checkbox label="Частково вибрано" indeterminate />
            <Checkbox label="Згода обов’язкова" invalid />
            <Checkbox label="Недоступно" disabled />
            <Checkbox label="Велика, для гостей" size="lg" defaultChecked />
          </div>
          <div>
            <Switch
              label="Пошук свого столу"
              hint="Відкривається за день до свята"
              defaultChecked
            />
            <Switch label="Щотижневий лист" />
            <Switch label="Недоступно" disabled />
          </div>
          <RadioGroup
            legend="Сторона"
            value={role}
            onValueChange={setRole}
            options={[
              { value: 'couple', label: 'Нареченої' },
              { value: 'organiser', label: 'Нареченого', hint: 'Родичі та друзі' },
            ]}
          />
        </Columns>
        <RadioGroup
          legend="Хто ви"
          appearance="cards"
          className="max-w-md"
          value={role}
          onValueChange={setRole}
          options={[
            { value: 'couple', label: 'Пара', hint: 'Власне весілля' },
            { value: 'organiser', label: 'Організатор', hint: 'Весілля клієнтів' },
          ]}
        />
        <Row>
          <Segmented
            label="Олена"
            appearance="answer"
            value={answer}
            onValueChange={setAnswer}
            options={[
              { value: 'yes', label: 'Буде' },
              { value: 'no', label: 'Не буде' },
            ]}
          />
          <Segmented
            label="Злата"
            appearance="answer"
            value={empty}
            onValueChange={setEmpty}
            options={[
              { value: 'yes', label: 'Буде' },
              { value: 'no', label: 'Не буде' },
            ]}
          />
          <Segmented
            label="Вигляд"
            value={view}
            onValueChange={setView}
            options={[
              { value: 'list', label: 'Список' },
              { value: 'plan', label: 'Зала' },
            ]}
          />
          <Stepper
            label="Місць за столом"
            value={seats}
            onValueChange={setSeats}
            min={2}
            max={14}
          />
          <Stepper label="Недоступно" value={4} onValueChange={() => {}} disabled />
        </Row>
      </Block>

      <Block title="Вкладки, фільтри, позначки">
        <Tabs defaultValue="all">
          <TabList aria-label="Події">
            <Tab value="all" count={150}>
              Усі
            </Tab>
            <Tab value="ceremony" count={150}>
              Церемонія
            </Tab>
            <Tab value="dinner" count={150}>
              Вечеря
            </Tab>
            <Tab value="second" count={40}>
              Другий день
            </Tab>
          </TabList>
          {['all', 'ceremony', 'dinner', 'second'].map((value) => (
            <TabPanel key={value} value={value} className="pt-3 text-text-muted">
              Вміст вкладки
            </TabPanel>
          ))}
        </Tabs>
        <ChipGroup label="Фільтри">
          {[
            ['yes', 'Прийдуть', 104],
            ['wait', 'Без відповіді', 40],
            ['unsent', 'Не надіслано', 7],
          ].map(([key, label, count]) => (
            <Chip
              key={key}
              active={chip === key}
              count={Number(count)}
              onClick={() => setChip(String(key))}
            >
              {label}
            </Chip>
          ))}
          <Chip disabled>Фільтри</Chip>
        </ChipGroup>
        <Row>
          <Badge>Чернетка</Badge>
          <Badge tone="ok">Відповіли</Badge>
          <Badge tone="warn">Не надіслано</Badge>
          <Badge tone="danger">Порушене правило</Badge>
          <span>
            Марко <Tag>4–12</Tag>
          </span>
          <span>
            Дарина <Tag>+1</Tag>
          </span>
          <ResponseStatus state="yes" label="Буде" />
          <ResponseStatus state="no" label="Не буде" />
          <ResponseStatus state="waiting" label="Чекаємо" />
          <ResponseStatus state="notInvited" label="Не запрошені" />
        </Row>
        <Row>
          <Monogram names={['Соломія', 'Данило']} connector="і" size="sm" />
          <Monogram names={['Соломія', 'Данило']} connector="і" />
          <Monogram names={['Zuzanna', 'Kacper']} connector="i" size="lg" />
          <Monogram names={['Мережка']} shape="square" />
        </Row>
      </Block>

      <Block title="Поверхні">
        <Row>
          <Dialog
            trigger={<Button>Діалог</Button>}
            title="Нова родина"
            description="Одне посилання на всю родину."
            footer={
              <>
                <DialogClose asChild>
                  <Button>Скасувати</Button>
                </DialogClose>
                <Button variant="primary">Додати</Button>
              </>
            }
          >
            <Field label="Назва родини">
              <Input placeholder="Ковальчуки" />
            </Field>
          </Dialog>
          <ConfirmDialog
            trigger={<Button variant="destructive">Підтвердження</Button>}
            title="Видалити гостя?"
            description="Марко зникне зі списку та з-за столу 4."
            confirmLabel="Видалити гостя"
            onConfirm={() => new Promise((resolve) => setTimeout(resolve, 600))}
          />
          <Sheet
            trigger={<Button>Нижній аркуш</Button>}
            title="Стіл 7"
            footer={
              <Button variant="primary" size="lg" block>
                Посадити родину
              </Button>
            }
          >
            <ul>
              {['Богдан Мельник', 'Ярина Мельник', 'Остап Гнатюк'].map((name) => (
                <li
                  key={name}
                  className="flex h-12 items-center border-t border-line first:border-0"
                >
                  {name}
                </li>
              ))}
            </ul>
          </Sheet>
          <Popover trigger={<Button>Поповер</Button>} label="Фільтри">
            <Checkbox label="Лише діти" />
            <Checkbox label="Без місця" defaultChecked />
          </Popover>
          <Menu trigger={<IconButton icon={MoreHorizontal} label="Дії з родиною" />}>
            <MenuItem icon={Pencil}>Редагувати</MenuItem>
            <MenuItem icon={Send}>Надіслати посилання</MenuItem>
            <MenuItem icon={Copy} disabled>
              Копіювати
            </MenuItem>
            <MenuSeparator />
            <MenuItem icon={Trash2} tone="danger">
              Видалити
            </MenuItem>
          </Menu>
          <Button
            onClick={() =>
              toast({ message: 'Збережено', action: { label: 'Скасувати', onClick: () => {} } })
            }
          >
            Тост
          </Button>
          <Button onClick={() => toast({ tone: 'error', message: 'Стіл 7 оновлено партнером.' })}>
            Тост помилки
          </Button>
        </Row>
        <Columns>
          <InlineError action={<Button size="xs">Спробувати ще раз</Button>}>
            Немає зв’язку. Перевірте інтернет і повторіть.
          </InlineError>
          <Notice tone="warn">Дедлайн відповідей за 6 днів.</Notice>
          <Notice tone="ok">Лист надіслано.</Notice>
        </Columns>
      </Block>

      <Block title="Таблиця">
        {selected ? (
          <SelectionBar count="1 родину вибрано">
            <Button size="sm" icon={Send}>
              Надіслати посилання
            </Button>
          </SelectionBar>
        ) : null}
        <div className="overflow-x-auto">
          <Table>
            <TableHead>
              <Th className="w-px">
                <span className="sr-only">Вибір</span>
              </Th>
              <Th
                sort={sort}
                onSort={() => setSort(sort === 'ascending' ? 'descending' : 'ascending')}
              >
                Ім’я
              </Th>
              <Th>Церемонія</Th>
              <Th sort={null} onSort={() => {}} numeric>
                Стіл
              </Th>
            </TableHead>
            <tbody>
              <GroupRow>
                <Td>
                  <Checkbox
                    aria-label="Вибрати родину Ковальчуків"
                    checked={selected}
                    onChange={(event) => setSelected(event.target.checked)}
                  />
                </Td>
                <th scope="rowgroup" colSpan={3} className="px-3 text-left text-body font-medium">
                  Ковальчуки <Badge tone="ok">Відповіли</Badge>
                </th>
              </GroupRow>
              <Tr>
                <Td />
                <Td>Олена Ковальчук</Td>
                <Td>
                  <ResponseStatus state="yes" label="Буде" />
                </Td>
                <Td numeric>4</Td>
              </Tr>
              <Tr selected>
                <Td />
                <Td>
                  Марко <Tag>4–12</Tag>
                </Td>
                <Td>
                  <ResponseStatus state="waiting" label="Чекаємо" />
                </Td>
                <Td numeric>12</Td>
              </Tr>
              <SkeletonRows rows={2} columns={4} />
            </tbody>
          </Table>
        </div>
        <div>
          <div className="mb-2 flex justify-between">
            <b className="font-medium">Церемонія</b>
            <span className="tabular-nums">96 з 150</span>
          </div>
          <Meter yes={96} no={8} total={150} />
          <p className="mt-1.5 text-caption text-text-muted">8 не зможуть, 46 ще не відповіли</p>
        </div>
      </Block>

      <Block title="Порожні стани й завантаження">
        <div className="grid gap-8 md:grid-cols-2">
          <EmptyState
            ornament={<Sprig />}
            title="Тут з’являться гості"
            description="Додайте родину вручну або перенесіть список із таблиці."
            action={<Button variant="primary">Додати родину</Button>}
            alternative={<Button variant="quiet">Імпортувати</Button>}
          />
          <div className="grid content-center gap-3">
            <Skeleton className="h-10 w-2/3" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-5/6" />
            <Skeleton className="h-24 w-full" />
          </div>
        </div>
      </Block>
    </main>
  );
}
