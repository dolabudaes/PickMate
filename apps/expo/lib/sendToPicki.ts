import { useRouter } from 'expo-router';
import { usePickMate } from '../store/PickMateStore';
import type { Product } from '../types';

export function useSendToPicki() {
  const router = useRouter();
  const { stagePickiProducts, openFullChat } = usePickMate();
  return (ids: string[], products?: Product[]) => {
    if (!ids.length) return;
    stagePickiProducts(ids, products);
    openFullChat();
    router.navigate({ pathname: '/ai', params: { view: 'chat' } });
  };
}
