const axe = '\u{1FA93}';

export default function babelPluginAxye({ types: t }) {
  function getKeyName(keyNode) {
    if (t.isIdentifier(keyNode)) return keyNode.name;
    if (t.isStringLiteral(keyNode)) return keyNode.value;
    if (t.isNumericLiteral(keyNode)) return String(keyNode.value);
    return null;
  }

  function isAxyeHookCall(node, scope, localNames) {
    if (!t.isCallExpression(node) || !t.isIdentifier(node.callee)) return false;
    if (!localNames.has(node.callee.name)) return false;

    const binding = scope.getBinding(node.callee.name);
    return Boolean(binding && binding.kind === 'module');
  }

  const innerVisitor = {
    CallExpression(path, state) {
      if (!isAxyeHookCall(path.node, path.scope, state.axyeLocalNames)) return;

      if (!path.node.arguments || path.node.arguments.length === 0) throw path.buildCodeFrameError(`[${axe} useAxye] Requires at least one argument.`);

      let current = path;
      while (current.parentPath?.isLogicalExpression() && current.key === 'left') {
        current = current.parentPath;
      }

      if (current.parentPath?.isVariableDeclarator() && current.key === 'init') return;

      throw path.buildCodeFrameError(`[${axe} useAxye] Must be used with a const/let/var declaration, like const { ... } = useAxye(...)`);
    },

    VariableDeclaration(path, state) {
      const declarations = path.node.declarations;

      if (declarations.findIndex((decl) => isAxyeHookCall(decl.init, path.scope, state.axyeLocalNames)) === -1) return;
      if (declarations.length !== 1) throw path.buildCodeFrameError(`[${axe} useAxye] Must be in its own declaration.`);

      const { id, init } = declarations[0];

      if (init.arguments.length !== 1) return;
      
      const hookName = init.callee.name;

      if (t.isObjectPattern(id)) {
        const declKind = path.node.kind;
        const StoreClassArg = t.cloneNode(init.arguments[0]);
        const programPath = path.findParent((p) => p.isProgram());
        const newNodes = [];

        let storeInstanceId = null;
        function getOrCreateStoreInstance() {
          if (!storeInstanceId) {
            storeInstanceId = path.scope.generateUidIdentifier('storeMethods');
            newNodes.push(
              t.variableDeclaration('const', [
                t.variableDeclarator(
                  storeInstanceId,
                  t.callExpression(t.memberExpression(t.identifier(hookName), t.identifier('useMethods')), [StoreClassArg]),
                ),
              ]),
            );
          }
          return storeInstanceId;
        }
        function buildMemberExpression(baseIdentifier, pathArray) {
          const validIdentifierRegex = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/;

          return pathArray.reduce((acc, pathPart) => {
            const isComputed = typeof pathPart === 'number' || !validIdentifierRegex.test(pathPart);
            const keyNode = typeof pathPart === 'number' ? t.numericLiteral(pathPart) : t.stringLiteral(pathPart);
            return t.memberExpression(acc, isComputed ? keyNode : t.identifier(pathPart), isComputed);
          }, baseIdentifier);
        }

        function getNonReactiveParentExpr(currentPath, currentDynamicSelectorId) {
          const methodsId = t.cloneNode(getOrCreateStoreInstance());

          const rootExpr = currentDynamicSelectorId
            ? t.callExpression(t.cloneNode(currentDynamicSelectorId), [methodsId])
            : methodsId;

          return buildMemberExpression(rootExpr, currentPath);
        }

        function extractArrayPaths(elements, currentPath, currentDynamicSelectorId) {
          elements.forEach((elem, index) => {
            if (elem === null) return;

            if (t.isRestElement(elem)) {
              if (!t.isIdentifier(elem.argument)) {
                throw path.buildCodeFrameError(`[${axe} useAxye] Nested patterns in array rest element are not supported - destructure rest separately.`);
              }

              const rawArrayExpr = getNonReactiveParentExpr(currentPath, currentDynamicSelectorId);
              const sliceCall = t.optionalCallExpression(
                t.optionalMemberExpression(rawArrayExpr, t.identifier('slice'), false, true),
                [t.numericLiteral(index)],
                false
              );
              const fallbackArray = t.logicalExpression('??', sliceCall, t.arrayExpression([]));

              newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(elem.argument, fallbackArray)]));
              return;
            }

            const keyNode = t.numericLiteral(index);
            const mockProp = t.objectProperty(keyNode, elem, true);

            extractStatePaths([mockProp], currentPath, currentDynamicSelectorId);
          });
        }

        function extractStatePaths(properties, currentPath = ['state'], currentDynamicSelectorId = null) {
          const excludedProps = [];
          
          properties.forEach((prop) => {
            if (t.isRestElement(prop)) {
              if (!t.isIdentifier(prop.argument)) {
                throw path.buildCodeFrameError(`[${axe} useAxye] Nested patterns in object rest element are not supported - destructure rest separately.`);
              }

              const rawObjExpr = getNonReactiveParentExpr(currentPath, currentDynamicSelectorId);

              if (excludedProps.length === 0) {
                const shallowCopy = t.objectExpression([t.spreadElement(rawObjExpr)]);
                newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(prop.argument, shallowCopy)]));
                return;
              }

              const restParamId = path.scope.generateUidIdentifier('rest');
              const patternProps = excludedProps.map(({ keyNode, isComputed }) =>
                t.objectProperty(
                  t.cloneNode(keyNode),
                  path.scope.generateUidIdentifier('unused'),
                  isComputed,
                  false
                )
              );
              patternProps.push(t.restElement(restParamId));

              const omitArrow = t.arrowFunctionExpression([t.objectPattern(patternProps)], restParamId);
              const safeObjExpr = t.logicalExpression('??', rawObjExpr, t.objectExpression([]));
              const iifeCall = t.callExpression(omitArrow, [safeObjExpr]);

              newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(prop.argument, iifeCall)]));
              return;
            }

            if (!t.isObjectProperty(prop)) return;

            const isLiteralKey = t.isStringLiteral(prop.key) || t.isNumericLiteral(prop.key);

            if (prop.computed && !isLiteralKey) {
              excludedProps.push({ keyNode: prop.key, isComputed: true });

              const inlineSelectorId = path.scope.generateUidIdentifier('dynamicSel');
              const selectorParam = path.scope.generateUidIdentifier('s');

              const rootExpr = currentDynamicSelectorId
                ? t.callExpression(t.cloneNode(currentDynamicSelectorId), [selectorParam])
                : selectorParam;

              const baseExpr = buildMemberExpression(rootExpr, currentPath);

              const computedMember = t.memberExpression(baseExpr, prop.key, true);
              const innerArrow = t.arrowFunctionExpression([selectorParam], computedMember);

              const deps = currentDynamicSelectorId
                ? [t.cloneNode(currentDynamicSelectorId), t.cloneNode(prop.key)]
                : [t.cloneNode(prop.key)];

              const useCallbackCall = t.callExpression(t.memberExpression(t.identifier('React'), t.identifier('useCallback')), [
                innerArrow,
                t.arrayExpression(deps),
              ]);

              newNodes.push(t.variableDeclaration('const', [t.variableDeclarator(inlineSelectorId, useCallbackCall)]));

              let targetValue = prop.value;
              let topLevelDefaultValue = null;

              if (t.isAssignmentPattern(targetValue)) {
                topLevelDefaultValue = targetValue.right;
                targetValue = targetValue.left;
              }

              if (t.isObjectPattern(targetValue)) {
                if (topLevelDefaultValue) {
                  throw path.buildCodeFrameError(`[${axe} useAxye] Default values on nested objects are not supported - set defaults only on final properties.`);
                }
                extractStatePaths(targetValue.properties, [], inlineSelectorId);
              } else if (t.isArrayPattern(targetValue)) {
                if (topLevelDefaultValue) {
                  throw path.buildCodeFrameError(`[${axe} useAxye] Default values on nested arrays are not supported - set defaults only on final properties.`);
                }
                extractArrayPaths(targetValue.elements, [], inlineSelectorId);
              } else {
                const dynamicValueId = path.scope.generateUidIdentifier('dynamicVal');
                newNodes.push(
                  t.variableDeclaration('const', [
                    t.variableDeclarator(dynamicValueId, t.callExpression(t.identifier(hookName), [StoreClassArg, inlineSelectorId])),
                  ]),
                );

                let finalValue = dynamicValueId;
                if (topLevelDefaultValue) {
                  finalValue = t.logicalExpression('??', dynamicValueId, topLevelDefaultValue);
                }
                newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(targetValue, finalValue)]));
              }

              return;
            }

            const keyName = t.isNumericLiteral(prop.key) ? prop.key.value : getKeyName(prop.key);
            if (keyName === null || keyName === undefined) {
              throw path.buildCodeFrameError(`[${axe} useAxye] Unsupported key type.`);
            }

            const isValidId = /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(String(keyName));
            const staticKeyNode = isValidId ? t.identifier(String(keyName)) : t.stringLiteral(String(keyName));
            excludedProps.push({ keyNode: staticKeyNode, isComputed: false });

            const nextPath = [...currentPath, keyName];

            let targetValue = prop.value;
            let defaultValue = null;

            if (t.isAssignmentPattern(targetValue)) {
              defaultValue = targetValue.right;
              targetValue = targetValue.left;
            }

            if (t.isObjectPattern(targetValue)) {
              if (defaultValue) {
                throw path.buildCodeFrameError(`[${axe} useAxye] Default values on nested objects are not supported - set defaults only on final properties.`);
              }
              extractStatePaths(targetValue.properties, nextPath, currentDynamicSelectorId);
            } else if (t.isArrayPattern(targetValue)) {
              if (defaultValue) {
                throw path.buildCodeFrameError(`[${axe} useAxye] Default values on nested arrays are not supported - set defaults only on final properties.`);
              }
              extractArrayPaths(targetValue.elements, nextPath, currentDynamicSelectorId);
            } else {
              const localIdentifier = targetValue;
              const selectorParam = path.scope.generateUidIdentifier('s');

              const rootExpr = currentDynamicSelectorId
                ? t.callExpression(t.cloneNode(currentDynamicSelectorId), [selectorParam])
                : selectorParam;

              const finalMemberExpression = buildMemberExpression(rootExpr, nextPath);

              let targetSelectorId;

              if (currentDynamicSelectorId) {
                targetSelectorId = path.scope.generateUidIdentifier('axyeDynamicSel');
                const innerArrow = t.arrowFunctionExpression([selectorParam], finalMemberExpression);

                const useCallbackCall = t.callExpression(t.memberExpression(t.identifier('React'), t.identifier('useCallback')), [
                  innerArrow,
                  t.arrayExpression([t.cloneNode(currentDynamicSelectorId)]),
                ]);
                newNodes.push(t.variableDeclaration('const', [t.variableDeclarator(targetSelectorId, useCallbackCall)]));
              } else {
                targetSelectorId = programPath.scope.generateUidIdentifier('axyeSel');
                const staticSelector = t.variableDeclaration('const', [
                  t.variableDeclarator(targetSelectorId, t.arrowFunctionExpression([selectorParam], finalMemberExpression)),
                ]);
                programPath.scope.data.axyeSelectors.push(staticSelector);
              }

              let useAxyeCall = t.callExpression(t.identifier(hookName), [StoreClassArg, targetSelectorId]);

              if (defaultValue) {
                useAxyeCall = t.logicalExpression('??', useAxyeCall, defaultValue);
              }

              newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(localIdentifier, useAxyeCall)]));
            }
          });
        }

        id.properties.forEach((prop) => {
          if (t.isRestElement(prop)) {
            const methodsId = getOrCreateStoreInstance();
            newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(prop.argument, t.cloneNode(methodsId))]));
            return;
          }

          if (!t.isObjectProperty(prop)) return;

          const rootKeyName = getKeyName(prop.key);

          if (rootKeyName === 'state') {
            let stateTarget = prop.value;
            let stateDefault = null;

            if (t.isAssignmentPattern(stateTarget)) {
              stateDefault = stateTarget.right;
              stateTarget = stateTarget.left;
            }

            if (t.isObjectPattern(stateTarget)) {
              if (stateDefault) {
                throw path.buildCodeFrameError(`[${axe} useAxye] Default values on nested objects are not supported - set defaults only on final properties.`);
              }
              extractStatePaths(stateTarget.properties);
            } else if (t.isArrayPattern(stateTarget)) {
              if (stateDefault) {
                throw path.buildCodeFrameError(`[${axe} useAxye] Default values on nested arrays are not supported - set defaults only on final properties.`);
              }
              extractArrayPaths(stateTarget.elements, ['state'], null);
            } else if (t.isIdentifier(stateTarget)) {
              const selectorParam = path.scope.generateUidIdentifier('s');
              const targetSelectorId = programPath.scope.generateUidIdentifier('axyeSel');

              const staticSelector = t.variableDeclaration('const', [
                t.variableDeclarator(
                  targetSelectorId,
                  t.arrowFunctionExpression([selectorParam], t.callExpression(t.memberExpression(selectorParam, t.identifier('_stateSnapshot')), []))
                )
              ]);

              programPath.scope.data.axyeSelectors.push(staticSelector);

              let useAxyeCall = t.callExpression(t.identifier(hookName), [StoreClassArg, targetSelectorId]);
              if (stateDefault) {
                useAxyeCall = t.logicalExpression('??', useAxyeCall, stateDefault);
              }
              newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(stateTarget, useAxyeCall)]));
            }
          } else {
            let localIdentifier = prop.value;
            let defaultValue = null;
            if (t.isAssignmentPattern(prop.value)) {
              localIdentifier = prop.value.left;
              defaultValue = prop.value.right;
            }
            const methodsId = getOrCreateStoreInstance();
            let methodAccess = t.memberExpression(methodsId, prop.key, prop.computed);
            if (defaultValue) {
              methodAccess = t.logicalExpression('??', methodAccess, defaultValue);
            }
            newNodes.push(t.variableDeclaration(declKind, [t.variableDeclarator(localIdentifier, methodAccess)]));
          }
        });
        path.replaceWithMultiple(newNodes);
      }
    }
  };

  return {
    name: 'babel-plugin-axye',
    visitor: {
      Program(path, state) {
        const code = state.file?.code;
        if (!code || !code.includes('axye')) return;

        const localNames = new Set();
        for (const node of path.node.body) {
          if (t.isImportDeclaration(node) && node.source.value === 'axye') {
            for (const spec of node.specifiers) {
              if (t.isImportDefaultSpecifier(spec)) {
                localNames.add(spec.local.name);
              } else if (t.isImportSpecifier(spec) && t.isIdentifier(spec.imported, { name: 'useAxye' })) {
                localNames.add(spec.local.name);
              }
            }
          }
        }

        if (localNames.size === 0) return;

        path.scope.data.axyeSelectors = [];
        state.axyeLocalNames = localNames;

        path.traverse(innerVisitor, state);
        
        const selectors = path.scope.data.axyeSelectors || [];
        if (selectors.length > 0) {
          path.unshiftContainer('body', selectors);
        }
      },
    },
  };
}
