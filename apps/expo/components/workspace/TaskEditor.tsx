import { useEffect, useMemo, useRef, useState } from 'react';
import { Image } from 'expo-image';
import { Platform, StyleSheet, Text, TextInput, View } from 'react-native';
import { usePickMate } from '../../store/PickMateStore';
import type { AgentTask, AgentTaskKind, AgentTaskPatch } from '../../lib/agentWorkspace';
import { ownedProductAmount, ownedProductDate, ownedProductMinorAmount, ownedProductMoney, type OwnedProduct } from '../../lib/ownedProducts';
import type { Product } from '../../types';
import { productDisplayImages } from '../../lib/images';
import { useDesign } from '../../theme';
import { acknowledgeAction, MotionPressable, Reveal, useMotionLayout } from '../design/Motion';
import { CategoryPicker, useCatalogMeta } from '../catalog/Browse';
import { Action, messageFor, taskKinds, useWorkspaceStyles } from './Workspace';

import { ReminderDatePicker } from './ReminderDatePicker';

const frequentKinds: AgentTaskKind[] = ['price_tracking', 'stock_tracking', 'price_comparison', 'return_reminder'];
const cadenceChoices = [
  { label: 'Never', value: '' }, { label: 'Daily', value: '1' }, { label: 'Weekly', value: '7' },
  { label: 'Monthly', value: 'monthly' }, { label: 'Custom', value: 'custom' },
] as const;

export function Field({ label, value, onChange, placeholder, numeric = false }: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  numeric?: boolean;
}) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  return (
    <View style={{ gap: 5 }}>
      <Text style={w.caption}>{label}</Text>
      <TextInput
        accessibilityLabel={label}
        value={value}
        onChangeText={onChange}
        autoCapitalize='none'
        placeholder={placeholder}
        placeholderTextColor={colors.textSoft}
        keyboardType={numeric ? 'decimal-pad' : 'default'}
        style={w.input}
      />
    </View>
  );
}
function money(value: string, currency: string) {
  if (!value.trim()) return null;
  const minor = ownedProductMinorAmount(value, currency);
  if (minor == null) throw Error('Enter a valid amount for ' + currency + '.');
  return minor;
}
function percentage(value: string) {
  if (!value.trim()) return null;
  const number = Number(value);
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim()) || number <= 0 || number > 100) {
    throw Error('Enter a drop percentage greater than 0 and at most 100.');
  }
  return number;
}
function deadline(value: string, original?: string | null) {
  if (original?.startsWith(value) && value) return original;
  const date = new Date(value + 'T00:00:00Z');
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(date.getTime()) || !date.toISOString().startsWith(value)) {
    throw Error('Enter a valid deadline as YYYY-MM-DD.');
  }
  return date.toISOString();
}

function localDay(value?: string | null) {
  if (!value) return '';
  const date = new Date(value);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-');
}

function localClock(value?: string | null) {
  if (!value) return '09:00';
  const date = new Date(value);
  return [date.getHours(), date.getMinutes()].map((part) => String(part).padStart(2, '0')).join(':');
}

function localSchedule(day: string, time: string, original?: string | null) {
  if (original && localDay(original) === day && localClock(original) === time) return original;
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time.trim());
  const date = match ? ownedProductDate(day, Number(match[1])) : null;
  if (!date || !match) throw Error('Enter a date and local time in YYYY-MM-DD and HH:MM format.');
  date.setMinutes(Number(match[2]), 0, 0);
  if (localClock(date.toISOString()) !== time.trim()) throw Error('Choose a time that exists in your timezone.');
  if (date.getTime() <= Date.now()) throw Error('Choose a future time.');
  return date.toISOString();
}

const commaList = (value: string) => value.split(',').map((part) => part.trim()).filter(Boolean);

function assetScheduleDate(value: string, original: string | null | undefined, endOfDay: boolean) {
  if (original && value === localDay(original)) return original;
  const date = ownedProductDate(value, endOfDay ? 23 : 9);
  if (!date) throw Error('Enter a valid date as YYYY-MM-DD.');
  if (endOfDay) date.setMinutes(59, 59, 999);
  if (date.getTime() <= Date.now()) throw Error('Choose a future date for this task.');
  return date.toISOString();
}

export function TaskEditor(
  { task, initialKind, allowedKinds, assetId, productId, productName, initialProducts = [], cancel, done }: {
    task?: AgentTask;
    initialKind?: AgentTaskKind;
    allowedKinds?: readonly AgentTaskKind[];
    assetId?: string;
    productId?: string;
    productName?: string;
    initialProducts?: Product[];
    cancel: () => void;
    done: (id: string, saved: AgentTask) => void;
  },
) {
  const { agentApi, searchCatalog, getProduct, cart, savedPicks } = usePickMate();
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const animateLayout = useMotionLayout();
  const [allKinds, setAllKinds] = useState(false);
  const [kind, setKind] = useState<AgentTaskKind>(task?.kind || initialKind || 'price_tracking');
  const singleDraftProduct = initialProducts.length === 1 ? initialProducts[0] : undefined;
  const [id, setId] = useState(productId || singleDraftProduct?.id || '');
  const initialProduct = getProduct(productId) || initialProducts[0];
  const [name, setName] = useState(productName || (initialProducts.length < 2 ? initialProduct?.name : undefined) || productId || '');
  const [currency, setCurrency] = useState((task?.currency || initialProduct?.currency || 'USD').toUpperCase());
  const [query, setQuery] = useState('');
  const [grouped, setGrouped] = useState(initialProducts.length > 1);
  const [group, setGroup] = useState<Product[]>(initialProducts.length > 1 ? initialProducts : []);
  const [matches, setMatches] = useState<Product[]>([]);
  const [searchNote, setSearchNote] = useState('');
  const [target, setTarget] = useState(task?.target_price_minor == null ? '' : ownedProductAmount(task.target_price_minor, task.currency));
  const [percent, setPercent] = useState(task?.threshold_percent?.toString() || '');
  const [merchant, setMerchant] = useState(task?.merchant || '');
  const [variant, setVariant] = useState(task?.variant || '');
  const [condition, setCondition] = useState(task?.condition || '');
  const [due, setDue] = useState(
    task?.kind === 'price_adjustment' || task?.kind === 'replenishment' || task?.kind === 'reminder' || task?.kind === 'need_watch'
      ? localDay(task.due_at)
      : task?.due_at?.slice(0, 10) || '',
  );
  const [clock, setClock] = useState(localClock(task?.due_at));
  const [title, setTitle] = useState(task?.title ?? '');
  const [need, setNeed] = useState(task?.query ?? '');
  const [category, setCategory] = useState(task?.category ?? '');
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [minBudget, setMinBudget] = useState(task?.min_price_minor == null ? '' : ownedProductAmount(task.min_price_minor, task.currency));
  const [minRating, setMinRating] = useState(task?.min_rating?.toString() ?? '');
  const [ratingExclusive, setRatingExclusive] = useState(Boolean(task?.rating_exclusive));
  const [brands, setBrands] = useState(task?.brands?.join(', ') ?? '');
  const [specs, setSpecs] = useState(task?.required_specs?.join(', ') ?? '');
  const [useCase, setUseCase] = useState(task?.use_case ?? '');
  const [notifyOn, setNotifyOn] = useState(task?.notify_on ?? 'new_match');
  const { meta, metaError, retryMeta } = useCatalogMeta();
  const shortcuts = useMemo(() => [...new Map([...cart, ...savedPicks].flatMap((item) => item.product
    ? [[item.product.id, item.product] as const] : [])).values()].slice(0, 8), [cart, savedPicks]);
  const [purchaseId, setPurchaseId] = useState(assetId || '');
  const [purchases, setPurchases] = useState<OwnedProduct[]>([]);
  const [purchaseNote, setPurchaseNote] = useState('');
  const [cadenceDays, setCadenceDays] = useState(task?.cadence_days?.toString() || '');
  const [cadenceMonths, setCadenceMonths] = useState(task?.cadence_months || 0);
  const [customRepeat, setCustomRepeat] = useState(Boolean(task?.cadence_days && ![1, 7].includes(task.cadence_days)));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const pending = useRef(false);
  const submissionId = useRef('');
  const previousPayload = useRef('');
  const offer = ['price_tracking', 'stock_tracking', 'price_comparison'].includes(kind);
  const catalog = ['product_research', 'alternative_search', 'alternative_monitoring'].includes(kind);
  const reminder = kind === 'return_reminder' || kind === 'warranty_reminder';
  const scheduled = kind === 'reminder';
  const goalWatch = kind === 'need_watch';
  const cartPrices = kind === 'cart_deals';
  const groupMode = grouped && kind === 'price_tracking';
  const canPick = offer || catalog || scheduled;
  const adjustment = kind === 'price_adjustment';
  const replenishment = kind === 'replenishment';
  const needsPurchase = adjustment || replenishment;
  const purchase = purchases.find((item) => item.id === purchaseId);
  const link = /^https?:\/\//i.test(query.trim());
  useEffect(() => {
    setMatches([]);
    setSearchNote('');
    if (!canPick || task || (id && !groupMode) || query.trim().length < 2 || link) return;
    let alive = true;
    setSearchNote('Searching catalog…');
    const timer = setTimeout(() =>
      void searchCatalog({ q: query.trim(), limit: 5 }).then((page) => {
        if (alive) {
          setMatches(page.items);
          setSearchNote(page.items.length ? '' : 'No catalog products matched.');
        }
      }).catch((e) => {
        if (alive) setSearchNote(messageFor(e));
      }), 200);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [query, id, link, canPick, groupMode, task, searchCatalog]);
  useEffect(() => {
    if (task || !needsPurchase) return;
    let alive = true;
    setPurchaseNote('Loading purchases…');
    void agentApi.listOwnedProducts().then((items) => {
      if (!alive) return;
      setPurchases(items);
      setPurchaseNote(items.length ? '' : 'Add a purchase in My Stuff first.');
    }).catch((e) => {
      if (alive) setPurchaseNote(messageFor(e));
    });
    return () => { alive = false; };
  }, [agentApi, needsPurchase, task]);

  function pickProduct(product: Product) {
    if (groupMode) {
      if (group.some((item) => item.id === product.id)) return;
      if (group.length >= 5 || (group.length > 0 && group[0].currency !== product.currency)) {
        setError('Choose up to five products with the same currency.');
        return;
      }
      animateLayout();
      setGroup([...group, product]);
    } else {
      setId(product.id);
      setName(product.name);
    }
    setError('');
    setCurrency(product.currency);
    setQuery('');
  }

  async function submit() {
    if (pending.current) return;
    pending.current = true;
    setSaving(true);
    setError('');
    try {
      const patch: AgentTaskPatch = {};
      if (kind === 'price_tracking') {
        patch.target_price_minor = money(target, currency);
        patch.threshold_percent = percentage(percent);
      }
      if (kind === 'alternative_monitoring') patch.target_price_minor = money(target, currency);
      if (offer) {
        patch.merchant = merchant.trim() || null;
        patch.variant = variant.trim() || null;
        patch.condition = condition.trim() || null;
      }
      if (reminder) patch.due_at = deadline(due, task?.due_at);
      if (scheduled || goalWatch) {
        if (!title.trim()) throw Error('Enter a title.');
        patch.title = title.trim();
      }
      if (scheduled) {
        if (!cadenceMonths && cadenceDays && !/^[1-9]\d{0,2}$/.test(cadenceDays)) throw Error('Enter a whole number of days.');
        patch.cadence_days = !cadenceMonths && cadenceDays ? Number(cadenceDays) : null;
        patch.cadence_months = cadenceMonths || null;
        patch.due_at = localSchedule(due, clock, task?.due_at);
        patch.timezone = task?.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC');
      }
      if (goalWatch) {
        patch.category = category || null;
        patch.query = need.trim() || null;
        patch.brands = commaList(brands);
        patch.required_specs = commaList(specs);
        patch.use_case = useCase.trim() || null;
        patch.min_price_minor = money(minBudget, currency);
        if (minRating.trim() && (!/^\d(?:\.\d{1,2})?$/.test(minRating.trim()) || Number(minRating) > 5)) throw Error('Enter a rating from 0 to 5.');
        patch.min_rating = minRating.trim() ? Number(minRating) : null;
        patch.rating_exclusive = minRating.trim() ? ratingExclusive : null;
        patch.target_price_minor = money(target, currency);
        patch.due_at = due ? localSchedule(due, clock, task?.due_at) : null;
        patch.notify_on = notifyOn;
      }
      if (adjustment) {
        patch.due_at = assetScheduleDate(due, task?.due_at, true);
        patch.variant = variant.trim() || null;
        patch.condition = condition.trim() || null;
      }
      if (replenishment) {
        if (!/^\d{1,3}$/.test(cadenceDays.trim()) || Number(cadenceDays) < 1 || Number(cadenceDays) > 365) {
          throw Error('Enter a reminder interval from 1 to 365 days.');
        }
        patch.cadence_days = Number(cadenceDays);
        if (due) patch.due_at = assetScheduleDate(due, task?.due_at, false);
      }
      if (task) {
        const updated = await agentApi.updateAgentTask(task.id, patch);
        acknowledgeAction();
        done(task.id, updated);
      } else {
        if (groupMode && group.length < 2) throw Error('Choose at least two products for a group watch.');
        if ((offer || catalog) && !groupMode && !id && !(offer && link)) {
          throw Error(
            catalog ? 'Choose a product from the catalog.' : 'Choose a catalog product or paste its full product URL.',
          );
        }
        if (reminder && !name.trim()) throw Error('Enter the name of the purchase.');
        if (needsPurchase && !purchase) throw Error('Choose a purchase from My Stuff.');
        if (adjustment && purchase) {
          if (purchase.amount_minor == null || !purchase.currency) throw Error('Record what you paid in My Stuff first.');
          if (!purchase.catalog_product_id && !purchase.product_url) {
            throw Error('Link the purchase to the catalog or enter its product page in My Stuff first.');
          }
        }
        const input = {
          kind,
          currency: cartPrices ? 'USD' : currency,
          asset_id: needsPurchase ? purchase?.id : undefined,
          product_id: id && canPick && !groupMode ? id : undefined,
          product_ids: groupMode ? group.map((item) => item.id) : undefined,
          product_name: !cartPrices && !groupMode && name.trim() && (id || reminder) ? name.trim() : undefined,
          product_url: link && !id && offer && !groupMode ? query.trim() : undefined,
          title: kind === 'shopping_digest' ? 'Weekly shopping digest' : patch.title,
          target_price_minor: patch.target_price_minor ?? undefined,
          threshold_percent: patch.threshold_percent ?? undefined,
          merchant: patch.merchant ?? undefined,
          variant: patch.variant ?? undefined,
          condition: patch.condition ?? undefined,
          due_at: patch.due_at ?? undefined,
          cadence_days: patch.cadence_days ?? undefined,
          cadence_months: patch.cadence_months ?? undefined,
          timezone: patch.timezone,
          category: patch.category ?? undefined,
          query: patch.query ?? undefined,
          brands: patch.brands,
          required_specs: patch.required_specs,
          use_case: patch.use_case ?? undefined,
          min_price_minor: patch.min_price_minor ?? undefined,
          min_rating: patch.min_rating ?? undefined,
          rating_exclusive: patch.rating_exclusive ?? undefined,
          notify_on: patch.notify_on,
        };
        const signature = JSON.stringify(input);
        if (signature !== previousPayload.current) {
          previousPayload.current = signature;
          submissionId.current = 'ui-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2);
        }
        const created = await agentApi.createAgentTask({ ...input, idempotency_key: submissionId.current });
        acknowledgeAction();
        done(created.id, created);
      }
    } catch (e) {
      setError(messageFor(e));
    } finally {
      pending.current = false;
      setSaving(false);
    }
  }
  const kinds = allowedKinds ?? (allKinds ? (Object.keys(taskKinds) as AgentTaskKind[]) : [...new Set([...frequentKinds, kind])]);
  return (
    <Reveal style={[w.panel, editorStyles.panel]}>
      <Text accessibilityRole='header' style={w.section}>{task ? 'Edit conditions' : 'Create a task'}</Text>
      {!task && kinds.length > 1 && (
        <View style={w.block}>
          <View style={w.row}>
            {kinds.map((k) => {
              const selected = k === kind;
              return (
                <MotionPressable
                  key={k}
                  accessibilityRole='button'
                  accessibilityState={{ selected }}
                  onPress={() => {
                    animateLayout();
                    setKind(k);
                  }}
                  style={[w.action, selected && { borderColor: colors.brand, backgroundColor: colors.brandSoft }]}
                >
                  <Text style={[w.actionLabel, selected && { color: colors.brandInk }]}>{taskKinds[k]}</Text>
                </MotionPressable>
              );
            })}
          </View>
          {!allowedKinds && <Action label={allKinds ? 'Fewer task types' : 'More task types'} icon={allKinds ? 'chevron-up' : 'chevron-down'} onPress={() => {
            animateLayout();
            setAllKinds(!allKinds);
          }} />}
        </View>
      )}
      {!task && kind === 'price_tracking' && <Action label={groupMode ? 'Watch one product' : 'Watch a group'}
        icon={groupMode ? 'cube-outline' : 'layers-outline'} onPress={() => {
          animateLayout();
          if (!grouped && id && getProduct(id)) setGroup([getProduct(id)!]);
          setGrouped(!grouped);
          setQuery('');
        }} />}
      {!task && groupMode && <View style={w.block}>
        <Text style={w.caption}>Any of these products can trigger the alert. {group.length} of 5 selected.</Text>
        {group.map((item) => <Action key={item.id} label={`Remove ${item.name.slice(0, 30)}`} icon='close'
          onPress={() => { animateLayout(); setGroup(group.filter((product) => product.id !== item.id)); }} />)}
      </View>}
      {!task && canPick && (id && !groupMode
        ? (
          <View style={w.block}>
            <Text style={w.caption}>Selected product</Text>
            <Text style={w.rowTitle}>{name || id}</Text>
            <Action
              label='Change product'
              onPress={() => {
                setId('');
                setName('');
                setQuery('');
              }}
            />
          </View>
        )
        : (
          <View style={w.block}>
            <Field
              label={scheduled ? 'Link a catalog product (optional)' : (catalog || groupMode) ? 'Search catalog' : 'Search catalog or paste a product URL'}
              value={query}
              onChange={setQuery}
              placeholder='Product name or model'
            />
            {searchNote ? <Text style={w.caption}>{searchNote}</Text> : null}
            {!query && shortcuts.length > 0 && <Text style={w.caption}>From your cart and favorites</Text>}
            {(query ? matches : shortcuts).filter((item) => !groupMode || !group.some(({ id }) => id === item.id)).map((p) => (
              <MotionPressable
                key={p.id}
                accessibilityRole='button'
                style={w.listRow}
                onPress={() => pickProduct(p)}
              >
                <Image accessible={false} source={productDisplayImages(p)[0]} contentFit='contain' style={[editorStyles.thumbnail, { backgroundColor: colors.surfaceMuted }]} />
                <Text style={[w.rowTitle, editorStyles.productTitle]}>{p.name}</Text>
              </MotionPressable>
            ))}
          </View>
        ))}
      {reminder && (
        <>
          {!task && <Field label='Purchase name' value={name} onChange={setName} />}
          <Field label='Deadline (YYYY-MM-DD)' value={due} onChange={setDue} />
        </>
      )}
      {(scheduled || goalWatch) && <Field label='Title' value={title} onChange={setTitle} />}
      {goalWatch && <>
        <Field label='What are you looking for?' value={need} onChange={setNeed} placeholder='Product or keyword' />
        <Action label={meta?.taxonomy?.find((item) => item.value === category)?.label ?? 'Choose a category'} icon='list-outline' onPress={() => setCategoryOpen(true)} />
        <CategoryPicker visible={categoryOpen} entries={meta?.taxonomy ?? []} selected={category} failure={metaError}
          onRetry={retryMeta} onClose={() => setCategoryOpen(false)} onSelect={setCategory} />
        <Field label={`Minimum price (${currency})`} numeric value={minBudget} onChange={setMinBudget} placeholder='Optional' />
        <Field label={`Maximum price (${currency})`} numeric value={target} onChange={setTarget} placeholder='Optional' />
        <Field label='Minimum rating out of 5' numeric value={minRating} onChange={setMinRating} placeholder='Optional' />
        {!!minRating.trim() && <Action label={ratingExclusive ? 'Above this rating' : 'At least this rating'} icon='star-outline'
          onPress={() => setRatingExclusive(!ratingExclusive)} />}
        <Field label='Brands separated by commas' value={brands} onChange={setBrands} placeholder='Optional' />
        <Field label='Must-have specs separated by commas' value={specs} onChange={setSpecs} placeholder='Optional' />
        <Field label='Use case' value={useCase} onChange={setUseCase} placeholder='Match when listed in the catalog' />
        <Action label={notifyOn === 'first_match' ? 'Notify once' : 'Notify on each new match'}
          icon='notifications-outline' onPress={() => setNotifyOn(notifyOn === 'first_match' ? 'new_match' : 'first_match')} />
      </>}
      {cartPrices && <View style={[w.panel, { backgroundColor: colors.surfaceWarm }]}>
        <Text style={w.rowTitle}>Your cart</Text>
        {cart.length ? cart.map((item) => <View key={item.id} style={w.between}>
          <Text numberOfLines={2} style={[w.body, w.shrink]}>{item.title}</Text>
          <Text style={w.caption}>×{item.quantity}</Text>
        </View>) : <Text style={w.body}>Add a product to compare cart prices.</Text>}
        <Text style={w.caption}>Simulated market</Text>
      </View>}
      {(scheduled || goalWatch) && <>
        {scheduled && Platform.OS !== 'web' ? <ReminderDatePicker value={due} onChange={setDue} />
          : <Field label={scheduled ? 'Reminder date (YYYY-MM-DD)' : 'Stop watching on (YYYY-MM-DD)'} value={due} onChange={setDue} placeholder={goalWatch ? 'Optional' : undefined} />}
        {(scheduled || Boolean(due)) && <Field label='Local time (HH:MM)' value={clock} onChange={setClock} />}
        {scheduled && <View style={w.block}>
          <Text style={w.rowTitle}>Repeat</Text>
          <View accessibilityRole='radiogroup' accessibilityLabel='Repeat reminder' style={w.row}>
            {cadenceChoices.map(({ label, value }) => {
              const selected = cadenceMonths ? value === 'monthly' : customRepeat ? value === 'custom' : value === cadenceDays;
              return <MotionPressable key={label} accessibilityRole='radio' accessibilityState={{ checked: selected }}
                style={[editorStyles.cadence, { backgroundColor: selected ? colors.brandSoft : colors.surfaceMuted }]}
                onPress={() => {
                  setCustomRepeat(value === 'custom');
                  setCadenceMonths(value === 'monthly' ? cadenceMonths || 1 : 0);
                  if (value !== 'custom' || !customRepeat) setCadenceDays(value === 'monthly' || value === 'custom' ? '' : value);
                }}>
                <Text style={{ color: selected ? colors.brandInk : colors.textSecondary, fontWeight: '700' }}>{label}</Text>
              </MotionPressable>;
            })}
          </View>
        </View>}
        {scheduled && customRepeat && <Field label='Repeat every (days)' numeric value={cadenceDays} onChange={setCadenceDays} placeholder='Leave empty for one reminder' />}
      </>}
      {!task && needsPurchase && (
        <View style={w.block}>
          <Text style={w.rowTitle}>Choose a purchase</Text>
          {purchaseNote ? <Text style={w.caption}>{purchaseNote}</Text> : null}
          {purchase
            ? (
              <View style={w.block}>
                <Text style={w.body}>{purchase.name}</Text>
                {adjustment && (
                  <Text style={w.caption}>
                    {purchase.amount_minor == null || !purchase.currency
                      ? 'Purchase price needed'
                      : 'Recorded purchase price · ' + ownedProductMoney(purchase.amount_minor, purchase.currency)}
                  </Text>
                )}
                <Action label='Change purchase' onPress={() => setPurchaseId('')} />
              </View>
            )
            : purchases.map((item) => (
              <MotionPressable
                key={item.id}
                accessibilityRole='button'
                style={w.listRow}
                onPress={() => setPurchaseId(item.id)}
              >
                <Text style={w.rowTitle}>{item.name}</Text>
              </MotionPressable>
            ))}
        </View>
      )}
      {adjustment && (
        <>
          <Field label='Watch through (YYYY-MM-DD)' value={due} onChange={setDue} />
          <Field label='Model or variant' value={variant} onChange={setVariant} placeholder='Optional' />
          <Field label='Condition' value={condition} onChange={setCondition} placeholder='Optional' />
          <Text style={w.caption}>Picki checks matched offers against what you paid. Check your merchant’s adjustment policy.</Text>
        </>
      )}
      {replenishment && (
        <>
          <Field label='Days between reminders' numeric value={cadenceDays} onChange={setCadenceDays} />
          <Field
            label='First reminder date (YYYY-MM-DD)'
            value={due}
            onChange={setDue}
            placeholder={task ? undefined : 'Optional. Defaults to one interval from today.'}
          />
        </>
      )}
      {kind === 'alternative_monitoring' && (
        <>
          <Field
            numeric
            label={'Maximum catalog price (' + currency + ')'}
            value={target}
            onChange={setTarget}
            placeholder='Optional'
          />
          <Text style={w.caption}>Picki checks the installed catalog for lower-priced items in the same category. Check compatibility before choosing one.</Text>
        </>
      )}
      {kind === 'shopping_digest' && <Text style={w.body}>Picki will review your shopping alerts every week.</Text>}
      {kind === 'price_tracking' && (
        <>
          <Field
            numeric
            label={'Target total (' + currency + ')'}
            value={target}
            onChange={setTarget}
            placeholder='Optional'
          />
          <Field
            numeric
            label='Drop from starting total (%)'
            value={percent}
            onChange={setPercent}
            placeholder='Optional'
          />
          <Text style={w.caption}>If you set both conditions, both must be met to trigger an alert.</Text>
        </>
      )}
      {offer && (
        <>
          <Text style={w.rowTitle}>Price filters</Text>
          <Field label='Merchant' value={merchant} onChange={setMerchant} placeholder='Any merchant' />
          <Field label='Model or variant' value={variant} onChange={setVariant} placeholder='Any variant' />
          <Field label='Condition' value={condition} onChange={setCondition} placeholder='Any condition' />
        </>
      )}
      {error ? <Text accessibilityLiveRegion='polite' style={w.error}>{error}</Text> : null}
      <View style={w.row}>
        <Action
          primary
          label={saving ? 'Saving…' : task ? 'Save changes' : replenishment || scheduled ? 'Schedule reminder' : cartPrices ? 'Compare cart prices' : 'Create task'}
          disabled={saving || (cartPrices && !cart.length)}
          onPress={() => void submit()}
        />
        <Action label='Cancel' disabled={saving} onPress={cancel} />
      </View>
    </Reveal>
  );
}

const editorStyles = StyleSheet.create({
  cadence: { minHeight: 44, justifyContent: 'center', paddingHorizontal: 13, borderRadius: 10 },
  panel: { width: '100%', maxWidth: 700 },
  thumbnail: { width: 46, height: 46, borderRadius: 8 },
  productTitle: { flex: 1, minWidth: 0 },
});
