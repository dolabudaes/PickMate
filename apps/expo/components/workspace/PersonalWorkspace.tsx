import { Redirect, router, useLocalSearchParams } from 'expo-router';
import { Platform, Text, View } from 'react-native';
import type { WorkspaceModule } from '../../lib/workspaceModules';
import { usePickMate } from '../../store/PickMateStore';
import { PersonalMemory } from './PersonalMemory';
import { ResearchComparisons } from './ServiceRecords';
import { ShoppingPlanner } from './ShoppingPlanner';
import { Action, Page, useWorkspaceStyles } from './Workspace';

export function PersonalWorkspace({ module }: { module: WorkspaceModule }) {
  const w = useWorkspaceStyles();
  const { planId, plannerDraftId, fromChat } = useLocalSearchParams<{ planId?: string; plannerDraftId?: string; fromChat?: string }>();
  const { pickiMessages } = usePickMate();
  const draft = pickiMessages.find((message) => message.id === plannerDraftId)?.planDraft;
  const back = fromChat === '1' ? 'chat' : 'tasks';
  const openTask = (taskId: string) => router.push({ pathname: '/ai', params: { view: 'tasks', taskId } });
  const native = Platform.OS !== 'web';
  if (native && module.id === 'memory') return <Redirect href={{ pathname: '/profile', params: { section: 'privacy' } }} />;

  return <Page flushTop>
    <Action label={back === 'chat' ? 'Chat' : 'My Tasks'} icon='chevron-back'
      onPress={() => router.replace({ pathname: '/ai', params: { view: back } })} />
    {!(native && module.id === 'planner') && <View style={w.block}>
      <Text accessibilityRole='header' style={[w.section, { fontSize: native ? 29 : 25 }]}>{module.label}</Text>
      {!native && <Text style={w.body}>{module.description}</Text>}
    </View>}
    {module.id === 'planner' && <ShoppingPlanner key={planId ?? plannerDraftId ?? 'plans'} initialPlanId={planId} initialDraft={draft} onOpenTask={openTask} />}
    {module.id === 'memory' && <PersonalMemory grouped />}
    {module.id === 'compare' && <ResearchComparisons all />}
  </Page>;
}
