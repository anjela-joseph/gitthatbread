// React + ReactDOM client + htm (JSX-like tagged templates, so components run without a compile step).
import React from 'react';
import { createRoot } from 'react-dom/client';
import htm from 'htm';

export const html = htm.bind(React.createElement);
export const { Fragment, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } = React;
export { createRoot };
export default React;
