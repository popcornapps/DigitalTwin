import { useFilter } from '../context/FilterContext';
import ManagerDashboard from './dashboards/ManagerDashboard';
import OperatorDashboard from './dashboards/OperatorDashboard';
import QualityDashboard from './dashboards/QualityDashboard';

// Thin switch: each persona ('Plant Manager' | 'Plant Operator' |
// 'Quality Engineer') renders a completely different dashboard. The actual
// content, state, and persona-specific helpers live in the three components
// under ./dashboards. Plant Manager is the default view.
export default function Dashboard() {
  const { selectedPersona } = useFilter();

  if (selectedPersona === 'Plant Operator') return <OperatorDashboard />;
  if (selectedPersona === 'Quality Engineer') return <QualityDashboard />;
  return <ManagerDashboard />;
}
