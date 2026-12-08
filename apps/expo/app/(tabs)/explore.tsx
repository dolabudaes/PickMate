import { useLocalSearchParams } from 'expo-router';
import { AppScreen } from '../../components/AppScreen';
import { ShoppingCatalog } from '../../components/ShoppingCatalog';

export default function ExploreScreen() {
  const { q, category, sort, search, maxPrice } = useLocalSearchParams<{ q?: string; category?: string; sort?: string; search?: string; maxPrice?: string }>();
  return <AppScreen padded={false}>
    <ShoppingCatalog query={typeof q === 'string' ? q.trim().slice(0, 160) : ''}
      category={typeof category === 'string' ? category.slice(0, 900) : ''} initialSort={typeof sort === 'string' ? sort : ''}
      initialMaxPrice={typeof maxPrice === 'string' && /^\d{1,8}(?:\.\d{1,2})?$/.test(maxPrice) ? maxPrice : ''}
      openSearch={search === '1'} />
  </AppScreen>;
}
