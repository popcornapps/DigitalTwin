import { useState, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Link, useLocation, useNavigate } from 'react-router-dom';
import { Search, Bell, Activity, FileText, Settings, Database, BrainCircuit, BarChart3, Inbox, TrendingUp, Gauge, Menu, X, Flame, Award } from 'lucide-react';
import { useAuth } from './context/AuthContext';
import Dashboard from './pages/Dashboard';
import BatchExplorer from './pages/BatchExplorer';
import ProcessMonitoring from './pages/ProcessMonitoring';
import GoldenBatch from './pages/GoldenBatch';
import AiCopilot from './pages/AiCopilot';
import ReviewDesk from './pages/ReviewDesk';
import KpiDeviationPrediction from './pages/KpiDeviationPrediction';
import SettingsPage from './pages/Settings';
import DcuDashboard from './pages/dcu/DcuDashboard';
import DcuProcessMonitoring from './pages/dcu/DcuProcessMonitoring';
import DcuDrumCycleExplorer from './pages/dcu/DcuDrumCycleExplorer';
import DcuAlertInbox from './pages/dcu/DcuAlertInbox';
import DcuKpiOverview from './pages/dcu/DcuKpiOverview';
import DcuGoldenCycle from './pages/dcu/DcuGoldenCycle';
import DcuAiCopilot from './pages/dcu/DcuAiCopilot';
import DcuSettings from './pages/dcu/DcuSettings';
import { FilterProvider, useFilter, PLANTS, PRODUCTS, DOMAINS, PHARMA_PERSONAS, DCU_PERSONAS } from './context/FilterContext';
import { CopilotProvider } from './context/CopilotContext';
import { DcuCopilotProvider } from './context/DcuCopilotContext';

export const PERSONA_CONFIGS: Record<string, { landingPage: string; visiblePages: string[] }> = {
  'Plant Manager': {
    landingPage: '/dashboard',
    visiblePages: ['/dashboard', '/batch-explorer', '/golden-batch', '/kpi-deviation-prediction', '/review-desk', '/ai-copilot', '/settings']
  },
  'Plant Operator': {
    landingPage: '/process-monitoring',
    visiblePages: ['/process-monitoring', '/batch-explorer', '/review-desk', '/ai-copilot', '/settings']
  },
  'Quality Engineer': {
    landingPage: '/batch-explorer',
    visiblePages: ['/batch-explorer', '/review-desk', '/ai-copilot', '/settings']
  }
};

// Entirely separate from PERSONA_CONFIGS above - DCU has its own persona set
// and its own route tree (/dcu/*), reusing only generic UI components.
export const DCU_PERSONA_CONFIGS: Record<string, { landingPage: string; visiblePages: string[] }> = {
  'Operations Manager': {
    landingPage: '/dcu/dashboard',
    visiblePages: ['/dcu/dashboard', '/dcu/drum-cycles', '/dcu/golden-cycle', '/dcu/alerts', '/dcu/kpis', '/dcu/ai-copilot', '/dcu/settings']
  },
  'Panel/Process Operator': {
    landingPage: '/dcu/process-monitoring',
    visiblePages: ['/dcu/process-monitoring', '/dcu/drum-cycles', '/dcu/alerts', '/dcu/ai-copilot', '/dcu/settings']
  },
  'Process/Quality Engineer': {
    landingPage: '/dcu/drum-cycles',
    visiblePages: ['/dcu/drum-cycles', '/dcu/alerts', '/dcu/ai-copilot', '/dcu/settings']
  }
};

function Sidebar({ open, onClose }: { open: boolean; onClose: () => void }) {
  const location = useLocation();
  const { selectedPersona, selectedDomain } = useFilter();
  const isActive = (path: string) => location.pathname === path || (path === '/dashboard' && location.pathname === '/');
  const isDcu = selectedDomain === 'Oil & Gas';

  const navItems = isDcu ? [
    { name: 'Dashboard', path: '/dcu/dashboard', icon: <BarChart3 size={20} className="shrink-0" /> },
    { name: 'Process Monitoring', path: '/dcu/process-monitoring', icon: <TrendingUp size={20} className="shrink-0" /> },
    { name: 'Drum Cycle Explorer', path: '/dcu/drum-cycles', icon: <Database size={20} className="shrink-0" /> },
    { name: 'Golden Cycle', path: '/dcu/golden-cycle', icon: <Award size={20} className="shrink-0" /> },
    { name: 'KPIs', path: '/dcu/kpis', icon: <Gauge size={20} className="shrink-0" /> },
    { name: 'Alert Inbox', path: '/dcu/alerts', icon: <Inbox size={20} className="shrink-0" /> },
    { name: 'AI Assistant', path: '/dcu/ai-copilot', icon: <BrainCircuit size={20} className="shrink-0" /> },
  ] : [
    { name: 'Dashboard', path: '/dashboard', icon: <BarChart3 size={20} className="shrink-0" /> },
    { name: 'Batch Explorer', path: '/batch-explorer', icon: <Database size={20} className="shrink-0" /> },
    { name: 'Process Monitoring', path: '/process-monitoring', icon: <TrendingUp size={20} className="shrink-0" /> },
    { name: 'Golden Batch', path: '/golden-batch', icon: <FileText size={20} className="shrink-0" /> },
    { name: 'KPI Prediction & Deviation', path: '/kpi-deviation-prediction', icon: <Gauge size={20} className="shrink-0" /> },
    { name: 'AI Review Desk', path: '/review-desk', icon: <Inbox size={20} className="shrink-0" /> },
    { name: 'AI Copilot', path: '/ai-copilot', icon: <BrainCircuit size={20} className="shrink-0" /> },
  ];

  const allowedPages = isDcu
    ? (DCU_PERSONA_CONFIGS[selectedPersona]?.visiblePages || [])
    : (PERSONA_CONFIGS[selectedPersona]?.visiblePages || []);
  const filteredNavItems = navItems.filter(item => allowedPages.includes(item.path));

  const settingsPath = isDcu ? '/dcu/settings' : '/settings';
  const showSettings = allowedPages.includes(settingsPath);

  return (
    <>
      {/* Below lg:, the sidebar overlays content instead of pushing it - this
          backdrop closes it on outside-click, matching the pattern already
          used for the persona dropdown in Header. */}
      {open && (
        <div className="fixed inset-0 bg-black/30 z-40 lg:hidden" onClick={onClose} />
      )}
      <nav
        className={`w-64 bg-white border-r border-gray-200 flex flex-col shrink-0 fixed inset-y-0 left-0 z-50 transition-transform duration-200 lg:static lg:z-auto lg:translate-x-0 ${
          open ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 flex items-center justify-between px-6 border-b border-gray-200">
          <div className="flex items-center min-w-0">
            {isDcu
              ? <Flame className="text-orange-600 mr-3 shrink-0" size={24} />
              : <Activity className="text-blue-600 mr-3 shrink-0" size={24} />}
            <h2 className="text-lg font-bold text-gray-900 tracking-tight truncate">{isDcu ? 'DigitalTwin' : 'PharmaTwin'}</h2>
          </div>
          <button onClick={onClose} className="lg:hidden text-gray-400 hover:text-gray-600 shrink-0" aria-label="Close menu">
            <X size={20} />
          </button>
        </div>
        <ul className="flex-1 py-4 space-y-1 overflow-y-auto">
          {filteredNavItems.map((item) => (
            <li key={item.path}>
              <Link
                to={item.path}
                onClick={onClose}
                className={`flex items-center gap-3 px-6 py-2.5 text-sm font-medium transition-colors min-w-0 ${isActive(item.path)
                    ? 'text-blue-600 bg-blue-50 border-r-4 border-blue-600'
                    : 'text-gray-600 hover:text-gray-900 hover:bg-gray-50 border-r-4 border-transparent'
                  }`}
              >
                {item.icon}
                <span className="truncate">{item.name}</span>
              </Link>
            </li>
          ))}
        </ul>
        {showSettings && (
          <div className="p-4 border-t border-gray-200">
            <Link to={settingsPath} onClick={onClose} className={`flex items-center gap-3 px-2 py-2 text-sm font-medium transition-colors min-w-0 ${location.pathname === settingsPath ? 'text-blue-600 font-bold' : 'text-gray-600 hover:text-gray-900'}`}>
              <Settings size={20} className="shrink-0" /> <span className="truncate">Settings</span>
            </Link>
          </div>
        )}
      </nav>
    </>
  );
}

function Header({ onMenuClick }: { onMenuClick: () => void }) {
  const {
    selectedPlant, setSelectedPlant,
    selectedProduct, setSelectedProduct,
    selectedPersona, setSelectedPersona,
    selectedDomain, setSelectedDomain
  } = useFilter();
  const isDcu = selectedDomain === 'Oil & Gas';
  const personaOptions = isDcu ? DCU_PERSONAS : PHARMA_PERSONAS;

  const { user, logout } = useAuth();
  const displayName = user?.name ?? user?.email ?? 'Signed in user';
  const initials = displayName
    .split(' ')
    .map((part) => part[0])
    .filter(Boolean)
    .slice(0, 2)
    .join('')
    .toUpperCase() || 'U';

  const [dropdownOpen, setDropdownOpen] = useState(false);

  return (
    <header className="h-16 bg-white border-b border-gray-200 flex items-center justify-between px-4 sm:px-6 shrink-0 select-none gap-2">
      <div className="flex items-center gap-2 sm:gap-4 min-w-0">
        <button onClick={onMenuClick} className="lg:hidden text-gray-500 hover:text-gray-700 shrink-0 p-1" aria-label="Open menu">
          <Menu size={22} />
        </button>
        <select
          value={selectedDomain}
          onChange={(e) => setSelectedDomain(e.target.value as typeof selectedDomain)}
          className="bg-gray-50 border border-gray-200 text-sm font-semibold text-gray-700 rounded-md px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer min-w-0 max-w-[9rem] sm:max-w-none"
        >
          {DOMAINS.map(d => <option key={d} value={d}>{d}</option>)}
        </select>
        <select
          value={selectedPlant}
          onChange={(e) => setSelectedPlant(e.target.value)}
          className="bg-gray-50 border border-gray-200 text-sm text-gray-700 rounded-md px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer min-w-0 max-w-[9rem] sm:max-w-none"
        >
          {PLANTS.map(p => <option key={p} value={p}>{p}</option>)}
        </select>
        {!isDcu && (
          <select
            value={selectedProduct}
            onChange={(e) => setSelectedProduct(e.target.value)}
            className="bg-gray-50 border border-gray-200 text-sm text-gray-700 rounded-md px-3 py-1.5 focus:outline-none focus:ring-2 focus:ring-blue-500 cursor-pointer min-w-0 max-w-[9rem] sm:max-w-none hidden sm:block"
          >
            {PRODUCTS.map(p => <option key={p} value={p}>{p}</option>)}
          </select>
        )}
      </div>
      <div className="flex items-center gap-3 sm:gap-6 shrink-0">
        <div className="hidden md:flex items-center bg-gray-50 border border-gray-200 rounded-md px-3 py-1.5 focus-within:ring-2 focus-within:ring-blue-500">
          <Search size={16} className="text-gray-400 mr-2 shrink-0" />
          <input type="text" placeholder="Search..." aria-label="Search" className="bg-transparent border-none text-sm outline-none text-gray-700 placeholder-gray-400 w-32 lg:w-48" />
        </div>
        <button className="text-gray-400 hover:text-gray-600 relative shrink-0" aria-label="Notifications">
          <Bell size={20} />
          <span className="absolute top-0 right-0 w-2 h-2 bg-red-500 rounded-full border border-white"></span>
        </button>

        <div className="relative min-w-0">
          <button
            onClick={() => setDropdownOpen(!dropdownOpen)}
            className="flex items-center gap-2 hover:bg-gray-50 p-1.5 rounded-lg border border-transparent hover:border-gray-200 transition-all focus:outline-none shadow-sm max-w-[12rem] md:max-w-[14rem]"
          >
            <div className="w-8 h-8 rounded-full bg-blue-100 flex items-center justify-center text-blue-700 font-bold text-sm shadow-inner shrink-0">
              {initials}
            </div>
            <div className="text-left hidden md:block select-none min-w-0">
              <div className="text-xs font-bold text-gray-800 leading-tight truncate">{displayName}</div>
              <div className="text-2xs font-semibold text-blue-600 mt-0.5 flex items-center gap-1 min-w-0">
                <span className="inline-block w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse shrink-0"></span>
                <span className="truncate">{selectedPersona}</span>
              </div>
            </div>
          </button>

          {dropdownOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setDropdownOpen(false)}></div>
              <div className="absolute right-0 mt-2 w-56 bg-white border border-gray-200 rounded-xl shadow-xl z-50 py-2 animate-fade-in-dropdown select-none">
                <div className="px-4 py-2 border-b border-gray-100 mb-1.5">
                  <span className="text-2xs font-bold text-gray-400 uppercase tracking-widest block">Active Profile</span>
                  <span className="text-sm font-extrabold text-gray-800 block mt-0.5 truncate">{displayName}</span>
                  <span className="inline-flex items-center gap-1.5 bg-blue-50 text-blue-700 text-2xs px-2 py-0.5 rounded-full font-bold mt-1.5">
                    {selectedPersona}
                  </span>
                </div>
                <div className="px-4 py-1 text-2xs font-bold text-gray-400 uppercase tracking-wider">
                  Switch Persona
                </div>
                <ul className="space-y-0.5 mt-1">
                  {personaOptions.map((role) => (
                    <li key={role}>
                      <button
                        onClick={() => {
                          setSelectedPersona(role);
                          setDropdownOpen(false);
                        }}
                        className={`w-full text-left px-4 py-2 text-sm font-semibold flex items-center justify-between transition-colors border-l-4 ${
                          selectedPersona === role
                            ? 'text-blue-600 bg-blue-50/70 border-blue-600 pl-3'
                            : 'text-gray-600 hover:bg-gray-50 hover:text-gray-900 border-transparent'
                        }`}
                      >
                        <span>{role}</span>
                        {selectedPersona === role && (
                          <svg className="h-3 w-3 text-blue-600 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={3} d="M5 13l4 4L19 7" />
                          </svg>
                        )}
                      </button>
                    </li>
                  ))}
                </ul>
                <div className="border-t border-gray-100 mt-1.5 pt-1.5">
                  <button
                    onClick={logout}
                    className="w-full text-left px-4 py-2 text-sm font-semibold text-red-600 hover:bg-red-50 transition-colors"
                  >
                    Sign out
                  </button>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </header>
  );
}

function AppContent() {
  const location = useLocation();
  const navigate = useNavigate();
  const { selectedPersona, selectedDomain } = useFilter();
  const [sidebarOpen, setSidebarOpen] = useState(false);

  // Close the mobile sidebar automatically on navigation - avoids it staying
  // open over the newly-loaded page after tapping a nav link.
  useEffect(() => {
    setSidebarOpen(false);
  }, [location.pathname]);

  useEffect(() => {
    const configs = selectedDomain === 'Oil & Gas' ? DCU_PERSONA_CONFIGS : PERSONA_CONFIGS;
    const config = configs[selectedPersona];
    if (!config) return;

    const currentPath = location.pathname;

    if (currentPath === '/') {
      navigate(config.landingPage, { replace: true });
      return;
    }
    if (!config.visiblePages.includes(currentPath)) {
      navigate(config.landingPage, { replace: true });
    }
  }, [selectedDomain, selectedPersona, location.pathname, navigate]);

  return (
    <div className="flex h-screen w-full bg-gray-50 font-sans overflow-hidden">
      <Sidebar open={sidebarOpen} onClose={() => setSidebarOpen(false)} />
      <div className="flex-1 flex flex-col min-w-0">
        <Header onMenuClick={() => setSidebarOpen(true)} />
        <main className="flex-1 overflow-y-auto p-4 sm:p-6">
          <div key={selectedPersona} className="animate-fade-in-content h-full">
            <Routes>
              <Route path="/" element={<Dashboard />} />
              <Route path="/dashboard" element={<Dashboard />} />
              <Route path="/batch-explorer" element={<BatchExplorer />} />
              <Route path="/process-monitoring" element={<ProcessMonitoring />} />
              <Route path="/golden-batch" element={<GoldenBatch />} />
              <Route path="/kpi-deviation-prediction" element={<KpiDeviationPrediction />} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/review-desk" element={<ReviewDesk />} />
              <Route path="/ai-copilot" element={<AiCopilot />} />
              <Route path="/dcu/dashboard" element={<DcuDashboard />} />
              <Route path="/dcu/process-monitoring" element={<DcuProcessMonitoring />} />
              <Route path="/dcu/drum-cycles" element={<DcuDrumCycleExplorer />} />
              <Route path="/dcu/golden-cycle" element={<DcuGoldenCycle />} />
              <Route path="/dcu/kpis" element={<DcuKpiOverview />} />
              <Route path="/dcu/alerts" element={<DcuAlertInbox />} />
              <Route path="/dcu/ai-copilot" element={<DcuAiCopilot />} />
              <Route path="/dcu/settings" element={<DcuSettings />} />
              <Route path="*" element={<div className="max-w-7xl mx-auto"><h2 className="text-xl text-gray-500 text-center mt-20">Page is under construction.</h2></div>} />
            </Routes>
          </div>
        </main>
      </div>
    </div>
  );
}

function App() {
  return (
    <BrowserRouter>
      <FilterProvider>
        <CopilotProvider>
          <DcuCopilotProvider>
            <AppContent />
          </DcuCopilotProvider>
        </CopilotProvider>
      </FilterProvider>
    </BrowserRouter>
  );
}

export default App;
