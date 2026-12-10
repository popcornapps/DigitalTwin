import { useFilter } from '../../context/FilterContext';
import DcuManagerDashboard from './dashboards/DcuManagerDashboard';
import DcuOperatorDashboard from './dashboards/DcuOperatorDashboard';
import DcuQualityDashboard from './dashboards/DcuQualityDashboard';

export default function DcuDashboard() {
  const { selectedPersona } = useFilter();
  if (selectedPersona === 'Panel/Process Operator') return <DcuOperatorDashboard />;
  if (selectedPersona === 'Process/Quality Engineer') return <DcuQualityDashboard />;
  return <DcuManagerDashboard />;
}
