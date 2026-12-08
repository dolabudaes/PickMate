import { router, useLocalSearchParams } from 'expo-router';
import { AppScreen } from '../../components/AppScreen';
import { PickiWorkspace } from '../../components/PickiWorkspace';
import { TasksWorkspace } from '../../components/workspace/AgentTasks';
import { AgentUpdates } from '../../components/workspace/AgentUpdates';
import { PersonalWorkspace } from '../../components/workspace/PersonalWorkspace';
import { MyTasks } from '../../components/workspace/MyTasks';
import { workspaceModule } from '../../lib/workspaceModules';
import { aiView } from '../../lib/navigation';

export default function AiScreen() {
  const { view, module, taskId, productId, create } = useLocalSearchParams<{ view?: string; module?: string; taskId?: string; productId?: string; create?: string }>();
  const section = aiView(view);
  if (section === 'tasks') {
    const service = workspaceModule(module);
    if (taskId || productId || create || service?.kinds?.length) {
      return <TasksWorkspace key={service?.id ?? 'all'} module={service} />;
    }
    if (service) return <PersonalWorkspace module={service} />;
    return <MyTasks onTools={() => router.replace({ pathname: '/ai', params: { view: 'chat', tools: '1' } })} />;
  }
  if (section === 'activity') return <AgentUpdates />;
  return <AppScreen padded={false}><PickiWorkspace /></AppScreen>;
}
