// gremlins-sites lists, for every Go source of the module in the current
// directory, the tokens gremlins v0.6.0 could mutate: the proof gate-mutate
// needs before it calls a changed file gremlins never reported `no-mutants`
// (fix gate-mutate-go-no-mutable-sites).
//
// It reads each file the way gremlins does (internal/engine/engine.go): every
// .go file under the directory that is not a _test.go, parsed with
// go/parser; the nodes gremlins mutates (internal/engine/node.go) are
// AssignStmt, BinaryExpr, BranchStmt, IncDecStmt and UnaryExpr, and a token is
// a site when gremlins maps it to a mutator (internal/engine/mappings.go). Which
// of those mutators are enabled is gate-mutate's call, not this program's.
//
// Output (stdout, JSON):
//
//	{ "version": 1, "config": [<.gremlins.* files in the directory>],
//	  "files": { "<module-relative path>": { "sites": [[<line>, "<token>"], ...] }
//	           | { "error": "<parse error>" } } }
//
// Standard library only: go-run builds it inside the Go container, next to
// gremlins, from the same module tree.
package main

import (
	"encoding/json"
	"go/ast"
	"go/parser"
	"go/token"
	"io/fs"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

// gremlins v0.6.0 TokenMutantType keys.
var mutable = map[token.Token]bool{
	token.ADD: true, token.ADD_ASSIGN: true, token.AND: true, token.AND_ASSIGN: true,
	token.AND_NOT: true, token.AND_NOT_ASSIGN: true, token.BREAK: true, token.CONTINUE: true,
	token.DEC: true, token.EQL: true, token.GEQ: true, token.GTR: true, token.INC: true,
	token.LAND: true, token.LEQ: true, token.LOR: true, token.LSS: true, token.MUL: true,
	token.MUL_ASSIGN: true, token.NEQ: true, token.OR: true, token.OR_ASSIGN: true,
	token.QUO: true, token.QUO_ASSIGN: true, token.REM: true, token.REM_ASSIGN: true,
	token.SHL: true, token.SHL_ASSIGN: true, token.SHR: true, token.SHR_ASSIGN: true,
	token.SUB: true, token.SUB_ASSIGN: true, token.XOR: true, token.XOR_ASSIGN: true,
}

type fileSites struct {
	Sites [][2]any `json:"sites,omitempty"`
	Error string   `json:"error,omitempty"`
}

func siteOf(n ast.Node) (token.Token, token.Pos, bool) {
	switch n := n.(type) {
	case *ast.AssignStmt:
		return n.Tok, n.TokPos, true
	case *ast.BinaryExpr:
		return n.Op, n.OpPos, true
	case *ast.BranchStmt:
		return n.Tok, n.TokPos, true
	case *ast.IncDecStmt:
		return n.Tok, n.TokPos, true
	case *ast.UnaryExpr:
		return n.Op, n.OpPos, true
	}
	return token.ILLEGAL, token.NoPos, false
}

func scan(path string) fileSites {
	set := token.NewFileSet()
	file, err := parser.ParseFile(set, path, nil, parser.ParseComments)
	if err != nil {
		return fileSites{Error: strings.SplitN(err.Error(), "\n", 2)[0]}
	}
	out := fileSites{Sites: [][2]any{}}
	ast.Inspect(file, func(n ast.Node) bool {
		tok, pos, ok := siteOf(n)
		if ok && mutable[tok] {
			out.Sites = append(out.Sites, [2]any{set.Position(pos).Line, tok.String()})
		}
		return true
	})
	return out
}

func main() {
	files := map[string]fileSites{}
	// An entry the walk cannot read is left out, as gremlins leaves it out: a
	// planned file missing from the output is an error in gate-mutate.
	walkErr := filepath.WalkDir(".", func(path string, d fs.DirEntry, err error) error {
		if err != nil || d == nil {
			return nil
		}
		if d.IsDir() || filepath.Ext(path) != ".go" || strings.HasSuffix(path, "_test.go") {
			return nil
		}
		files[filepath.ToSlash(path)] = scan(path)
		return nil
	})
	if walkErr != nil {
		os.Stderr.WriteString("gremlins-sites: " + walkErr.Error() + "\n")
		os.Exit(1)
	}
	config, _ := filepath.Glob(".gremlins.*")
	sort.Strings(config)
	if config == nil {
		config = []string{}
	}
	enc := json.NewEncoder(os.Stdout)
	if err := enc.Encode(map[string]any{"version": 1, "config": config, "files": files}); err != nil {
		os.Stderr.WriteString("gremlins-sites: " + err.Error() + "\n")
		os.Exit(1)
	}
}
