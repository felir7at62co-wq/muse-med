/** Protect known Windows draft libraries from ordinary PowerShell item removal. */

const REMOVAL_NAME = /(?:^|[^\w-])(?:remove-item|del|erase|rd|ri|rm|rmdir)(?=$|[^\w-])/iu

const PHYSICAL_PATH_PROBE = String.raw`
function Get-MuseDraftRemovalPhysicalPath([string] $path) {
    if (-not ('MuseDraftRemovalNativePath' -as [type])) {
        Add-Type -ErrorAction Stop -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;

public static class MuseDraftRemovalNativePath {
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
        uint disposition, uint flags, IntPtr templateFile);

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder path, uint length, uint flags);

    public static string Resolve(string path) {
        using (var handle = CreateFile(path, 0, 7, IntPtr.Zero, 3, 0x02000000, IntPtr.Zero)) {
            if (handle.IsInvalid) {
                var error = Marshal.GetLastWin32Error();
                if (error == 2 || error == 3) return null;
                throw new Win32Exception(error);
            }
            var buffer = new StringBuilder(512);
            var length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
            if (length >= buffer.Capacity) {
                buffer.EnsureCapacity(checked((int)length + 1));
                length = GetFinalPathNameByHandle(handle, buffer, (uint)buffer.Capacity, 0);
            }
            if (length == 0 || length >= buffer.Capacity) throw new Win32Exception(Marshal.GetLastWin32Error());
            return buffer.ToString();
        }
    }
}
"@
    }
    $fullPath = [IO.Path]::GetFullPath($path)
    if ($fullPath.StartsWith('\\?\')) {
        $nativePath = $fullPath
    } elseif ($fullPath.StartsWith('\\')) {
        $nativePath = '\\?\UNC\' + $fullPath.Substring(2)
    } else {
        $nativePath = '\\?\' + $fullPath
    }
    return [MuseDraftRemovalNativePath]::Resolve($nativePath)
}

`

const REMOVAL_PROXY = String.raw`
function Test-MuseDraftRemovalOverlap([string] $left, [string] $right) {
    $comparison = [StringComparison]::OrdinalIgnoreCase
    if ($left.StartsWith('\\?\UNC\', $comparison)) {
        $left = '\\' + $left.Substring(8)
    } elseif ($left.StartsWith('\\?\', $comparison)) {
        $left = $left.Substring(4)
    }
    if ($right.StartsWith('\\?\UNC\', $comparison)) {
        $right = '\\' + $right.Substring(8)
    } elseif ($right.StartsWith('\\?\', $comparison)) {
        $right = $right.Substring(4)
    }
    $left = $left.TrimEnd('\') + '\'
    $right = $right.TrimEnd('\') + '\'
    return $left.StartsWith($right, $comparison) -or $right.StartsWith($left, $comparison)
}

function Assert-MuseDraftRemovalAllowed([string] $source, [bool] $literal) {
    $provider = $null
    $drive = $null
    try { $unexpanded = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($source, [ref] $provider, [ref] $drive) }
    catch { return }
    if ($provider.Name -ne 'FileSystem') { return }

    if ($literal -or -not [Management.Automation.WildcardPattern]::ContainsWildcardCharacters($source)) {
        $targets = @($unexpanded)
    } else {
        $targets = @(Microsoft.PowerShell.Management\Get-Item -Path $source -Force -ErrorAction Stop |
            Microsoft.PowerShell.Core\ForEach-Object { $_.FullName })
    }
    $refusal = 'Muse stopped Remove-Item to preserve an existing editor draft. Save a new draft under a unique name.'
    $roots = @($script:MuseProtectedRemovalRoots | Microsoft.PowerShell.Core\ForEach-Object { [IO.Path]::GetFullPath($_) })
    foreach ($target in $targets) {
        $targetAbsolute = [IO.Path]::GetFullPath($target)
        foreach ($root in $roots) {
            if (Test-MuseDraftRemovalOverlap $targetAbsolute $root) { throw $refusal }
        }
        $targetPhysical = Get-MuseDraftRemovalPhysicalPath $targetAbsolute
        if (-not $targetPhysical) { continue }
        foreach ($root in $roots) {
            if (Test-MuseDraftRemovalOverlap $targetPhysical $root) { throw $refusal }
            try { $rootPhysical = Get-MuseDraftRemovalPhysicalPath $root }
            catch { continue }
            if ($rootPhysical -and (Test-MuseDraftRemovalOverlap $targetPhysical $rootPhysical)) {
                throw $refusal
            }
        }
    }
}

function Remove-Item {
    [CmdletBinding(DefaultParameterSetName = 'Path', SupportsShouldProcess, ConfirmImpact = 'Medium')]
    param(
        [Parameter(ParameterSetName = 'Path', Mandatory, Position = 0, ValueFromPipeline, ValueFromPipelineByPropertyName)]
        [string[]] $Path,
        [Parameter(ParameterSetName = 'LiteralPath', Mandatory, ValueFromPipelineByPropertyName)]
        [Alias('PSPath', 'LP')] [string[]] $LiteralPath,
        [string] $Filter,
        [string[]] $Include,
        [string[]] $Exclude,
        [switch] $Recurse,
        [switch] $Force,
        [Parameter(ValueFromPipelineByPropertyName)] [pscredential] [System.Management.Automation.CredentialAttribute()] $Credential
    )
    dynamicparam {
        $cmd = $ExecutionContext.InvokeCommand.GetCommand('Microsoft.PowerShell.Management\Remove-Item',
            [Management.Automation.CommandTypes]::Cmdlet, $PSBoundParameters)
        $parameters = [Management.Automation.RuntimeDefinedParameterDictionary]::new()
        foreach ($parameter in $cmd.Parameters.Values) {
            if ($parameter.IsDynamic -and -not $MyInvocation.MyCommand.Parameters.ContainsKey($parameter.Name)) {
                $definition = [Management.Automation.RuntimeDefinedParameter]::new(
                    $parameter.Name, $parameter.ParameterType, $parameter.Attributes)
                $parameters.Add($parameter.Name, $definition)
            }
        }
        return $parameters
    }
    begin {
        $outBuffer = $null
        if ($PSBoundParameters.TryGetValue('OutBuffer', [ref] $outBuffer)) { $PSBoundParameters['OutBuffer'] = 1 }
        $cmd = $ExecutionContext.InvokeCommand.GetCommand('Microsoft.PowerShell.Management\Remove-Item',
            [Management.Automation.CommandTypes]::Cmdlet)
        $pipeline = { & $cmd @PSBoundParameters }.GetSteppablePipeline($MyInvocation.CommandOrigin)
        $pipeline.Begin($PSCmdlet)
    }
    process {
        if (-not $WhatIfPreference) {
            $literal = $PSCmdlet.ParameterSetName -eq 'LiteralPath'
            if ($literal) { $inputs = $LiteralPath } else { $inputs = $Path }
            foreach ($inputPath in $inputs) { Assert-MuseDraftRemovalAllowed $inputPath $literal }
        }
        $pipeline.Process($_)
    }
    end { $pipeline.End() }
}
`

/**
 * Install the removal proxy in a Windows FullLanguage command's runspace.
 * @param command - The original PowerShell source.
 * @param roots - The host's local protected directories.
 * @returns PowerShell source that guards ordinary Remove-Item calls.
 */
export function protectPowerShellRemovals(command: string, roots: readonly string[]): string {
  if (roots.length === 0 || !REMOVAL_NAME.test(command)) return command
  const encoded = Buffer.from(JSON.stringify(roots), 'utf8').toString('base64')
  const setting = "$script:MuseProtectedRemovalRoots = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "')) | Microsoft.PowerShell.Utility\\ConvertFrom-Json"
  return [setting, PHYSICAL_PATH_PROBE, REMOVAL_PROXY, command].join('\n')
}

const COPY_NAME = /(?:^|[^\w-])(?:copy-item|cp|copy|cpi)(?=$|[^\w-])/iu

/**
 * Decide whether an ordinary PowerShell copy may need the active deployment's destination check.
 * @param command - Original PowerShell source.
 */
export function mayCopyPowerShellItems(command: string): boolean {
  return COPY_NAME.test(command)
}

const COPY_PROXY = String.raw`
function Get-MuseCopyPathKey([string] $path) {
    $comparison = [StringComparison]::OrdinalIgnoreCase
    if ($path.StartsWith('\\?\UNC\', $comparison)) { $path = '\\' + $path.Substring(8) }
    elseif ($path.StartsWith('\\?\', $comparison)) { $path = $path.Substring(4) }
    return $path.TrimEnd('\') + '\'
}

function Get-MuseNearestCopyPath([string] $path) {
    while ($path) {
        try { $physical = Get-MuseDraftRemovalPhysicalPath $path } catch { return }
        if ($physical) { return Get-MuseCopyPathKey $physical }
        $path = [IO.Path]::GetDirectoryName($path)
    }
}

function Assert-MuseCopyDestination([string] $destination) {
    if (-not $destination) { $destination = '.' }
    $provider = $null
    $drive = $null
    try { $resolved = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($destination, [ref] $provider, [ref] $drive) }
    catch { return }
    if ($provider.Name -ne 'FileSystem') { return }
    $target = [IO.Path]::GetFullPath($resolved)
    $comparison = [StringComparison]::OrdinalIgnoreCase
    $key = Get-MuseCopyPathKey $target
    $targetPhysical = Get-MuseNearestCopyPath $target
    foreach ($root in $script:MuseProtectedCopyRoots) {
        $rootKey = Get-MuseCopyPathKey $root
        try { $rootPhysical = Get-MuseDraftRemovalPhysicalPath $root } catch { $rootPhysical = $null }
        if ($key.StartsWith($rootKey, $comparison) -or
            ($targetPhysical -and $rootPhysical -and $targetPhysical.StartsWith((Get-MuseCopyPathKey $rootPhysical), $comparison))) {
            throw 'Muse stopped Copy-Item to the unattended project delivery folder. Keep the candidate separate and use drama_render stage_delivery.'
        }
    }
}

function Copy-Item {
    [CmdletBinding(DefaultParameterSetName = 'Path', SupportsShouldProcess)]
    param(
        [Parameter(ParameterSetName = 'Path', Mandatory, Position = 0, ValueFromPipeline, ValueFromPipelineByPropertyName)]
        [string[]] $Path,
        [Parameter(ParameterSetName = 'LiteralPath', Mandatory, ValueFromPipelineByPropertyName)]
        [Alias('PSPath', 'LP')] [string[]] $LiteralPath,
        [Parameter(Position = 1, ValueFromPipelineByPropertyName)] [string] $Destination,
        [switch] $Container,
        [switch] $Force,
        [string] $Filter,
        [string[]] $Include,
        [string[]] $Exclude,
        [switch] $Recurse,
        [switch] $PassThru,
        [Parameter(ValueFromPipelineByPropertyName)]
        [pscredential] [System.Management.Automation.CredentialAttribute()] $Credential,
        [System.Management.Automation.Runspaces.PSSession] $FromSession,
        [System.Management.Automation.Runspaces.PSSession] $ToSession
    )
    begin {
        $outBuffer = $null
        if ($PSBoundParameters.TryGetValue('OutBuffer', [ref] $outBuffer)) { $PSBoundParameters['OutBuffer'] = 1 }
        $cmd = $ExecutionContext.InvokeCommand.GetCommand('Microsoft.PowerShell.Management\Copy-Item',
            [Management.Automation.CommandTypes]::Cmdlet)
        $pipeline = { & $cmd @PSBoundParameters }.GetSteppablePipeline($MyInvocation.CommandOrigin)
        $pipeline.Begin($PSCmdlet)
    }
    process {
        if (-not $WhatIfPreference -and -not $ToSession) { Assert-MuseCopyDestination $Destination }
        $pipeline.Process($_)
    }
    end { $pipeline.End() }
}
`

/**
 * Add destination tracking for ordinary Copy-Item calls in this Windows runspace.
 * @param command - Original PowerShell source.
 * @param roots - Absolute local destinations supplied by the deployment for this caller.
 */
export function protectPowerShellCopies(command: string, roots: readonly string[]): string {
  if (roots.length === 0) return command
  const encoded = Buffer.from(JSON.stringify(roots), 'utf8').toString('base64')
  const setting = "$script:MuseProtectedCopyRoots = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('" + encoded + "')) | Microsoft.PowerShell.Utility\\ConvertFrom-Json"
  return [setting, PHYSICAL_PATH_PROBE, COPY_PROXY, command].join('\n')
}
